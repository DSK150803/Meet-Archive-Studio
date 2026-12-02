(() => {
  const DB_NAME = 'meet-archive-local';
  const STORE = 'recordings';
  const localState = { items: [], activeId: null, activeUrl: null, captionUrl: null, playerDuration: 0, worker: null, workerCalls: new Map(), callId: 0, transcribing: false };

  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, {keyPath:'id'});
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Browser storage is unavailable.'));
    });
  }

  async function dbRequest(mode, operation) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = operation(transaction.objectStore(STORE));
      let result;
      request.onsuccess = () => { result = request.result; };
      request.onerror = () => reject(request.error || new Error('Browser storage failed.'));
      transaction.onabort = () => reject(transaction.error || new Error('Browser storage was interrupted.'));
      transaction.oncomplete = () => { db.close(); resolve(result); };
    });
  }

  const allItems = () => dbRequest('readonly', (store) => store.getAll());
  const getItem = (id) => dbRequest('readonly', (store) => store.get(id));
  const putItem = (item) => dbRequest('readwrite', (store) => store.put(item));
  const deleteItem = (id) => dbRequest('readwrite', (store) => store.delete(id));
  const sizeLabel = (bytes) => bytes ? `${(bytes / 1048576).toFixed(bytes > 104857600 ? 0 : 1)} MB` : 'Size unknown';

  async function addRecording({name, handle, blob, savedAt = Date.now()}) {
    if (!handle && !blob) throw new Error('No local file was provided.');
    const file = handle ? await handle.getFile() : blob;
    const item = {
      id: crypto.randomUUID(), name: name || file.name || 'Meeting recording',
      handle: handle || null, blob: handle ? null : file,
      size: file.size, type: file.type || 'video/webm', savedAt,
      transcript: '', transcriptModel: '', transcriptSegments: []
    };
    await putItem(item);
    window.meetRecordingNames?.note(item.name);
    await refreshLocal();
    return item;
  }

  async function refreshLocal() {
    const root = $('#local-list');
    try {
      localState.items = (await allItems()).sort((a,b) => b.savedAt - a.savedAt);
      localState.items.forEach((item) => window.meetRecordingNames?.note(item.name));
      $('#local-count').textContent = `${localState.items.length} file${localState.items.length === 1 ? '' : 's'}`;
      if (!localState.items.length) {
        root.innerHTML = '<div class="empty-card"><div class="empty-icon">◉</div><h3>No local recordings yet</h3><p>Record a Meet tab, or add a video or audio file already saved on this device.</p><button class="text-button" data-go="capture">Open recorder ↗</button></div>';
        return;
      }
      root.innerHTML = localState.items.map((item) => {
        const date = new Date(item.savedAt);
        return `<article class="meeting-card local-file-card"><div class="meeting-date"><strong>${day(date)}</strong><span>${month(date)}</span></div><div class="meeting-info"><h3>${escapeHtml(item.name)}</h3><p>${escapeHtml(formatDate(date))} · ${sizeLabel(item.size)}</p><div class="status-line ${item.transcript ? 'good' : ''}">${item.transcript ? 'Transcript ready · stored in this browser' : 'Ready to play or transcribe'}</div></div><div class="meeting-actions"><button class="mini-button primary" data-local-open="${item.id}">▶ Play ${item.type?.startsWith('audio/') ? 'audio' : 'video'}</button><button class="mini-button" data-local-transcribe="${item.id}">Transcribe</button><button class="mini-button danger" data-local-remove="${item.id}">Remove from list</button></div></article>`;
      }).join('');
    } catch (error) {
      root.innerHTML = `<div class="empty-card"><h3>Local library unavailable</h3><p>${escapeHtml(error.message)}</p></div>`;
    }
  }

  async function getLocalFile(item) {
    if (item.handle) {
      if (typeof item.handle.queryPermission === 'function' && await item.handle.queryPermission({mode:'read'}) !== 'granted') {
        const permission = await item.handle.requestPermission({mode:'read'});
        if (permission !== 'granted') throw new Error('File access was not granted.');
      }
      return item.handle.getFile();
    }
    if (item.blob) return item.blob;
    throw new Error('The saved file is no longer available. Add it again from your device.');
  }

  async function openLocal(id) {
    const item = await getItem(id);
    if (!item) { toast('This recording is no longer in your local library.'); return; }
    try {
      const file = await getLocalFile(item);
      if (localState.activeUrl) URL.revokeObjectURL(localState.activeUrl);
      localState.activeUrl = URL.createObjectURL(file);
      localState.activeId = id;
      $('#local-dialog-title').textContent = item.name;
      const isAudio = (file.type || item.type || '').startsWith('audio/');
      const video = $('#local-video'), audio = $('#local-audio');
      video.hidden = isAudio; audio.hidden = !isAudio;
      const player = isAudio ? audio : video;
      player.src = localState.activeUrl; player.load();
      $('#local-player-shell').hidden = isAudio;
      $('#repair-local-video').hidden = isAudio || !/webm/i.test(file.type || item.type || item.name);
      if (!isAudio) setupVideoPlayer(item, file);
      $('#transcribe-status').textContent = item.transcript ? 'Transcript is ready.' : 'Select Transcribe to create a transcript on this device.';
      $('#local-transcript').textContent = item.transcript || '';
      $('#local-transcript').hidden = !item.transcript;
      $('#download-local-transcript').hidden = !item.transcript;
      $('#transcribe-local').textContent = item.transcript ? 'Transcribe again' : 'Transcribe on this device';
      $('#local-dialog').showModal();
    } catch (error) { toast(`Could not open recording: ${error.message}`); }
  }

  async function openAndTranscribe(id) {
    await openLocal(id);
    if (localState.activeId === id) await transcribeLocal();
  }

  function videoTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const whole = Math.floor(seconds);
    const parts = [Math.floor(whole / 3600), Math.floor(whole % 3600 / 60), whole % 60];
    return parts[0] ? `${parts[0]}:${String(parts[1]).padStart(2,'0')}:${String(parts[2]).padStart(2,'0')}` : `${parts[1]}:${String(parts[2]).padStart(2,'0')}`;
  }

  function playerDuration() {
    const duration = $('#local-video').duration;
    return Number.isFinite(duration) && duration > 0 ? Math.max(duration, localState.playerDuration) : localState.playerDuration;
  }

  function updateVideoControls() {
    const video = $('#local-video'), duration = playerDuration();
    $('#video-play').textContent = video.paused ? '▶' : 'Ⅱ';
    $('#video-play').setAttribute('aria-label', video.paused ? 'Play video' : 'Pause video');
    $('#video-time').textContent = `${videoTime(video.currentTime)} / ${videoTime(duration)}`;
    $('#video-seek').value = duration ? Math.min(1000, Math.round(video.currentTime / duration * 1000)) : 0;
    $('#video-mute').textContent = video.muted || video.volume === 0 ? '🔇' : '🔊';
  }

  function seekVideo(seconds) {
    const video = $('#local-video'), duration = playerDuration();
    if (!duration) return;
    try { video.currentTime = Math.max(0, Math.min(seconds, duration - 0.05)); }
    catch { $('#transcribe-status').textContent = 'This file cannot seek yet. Use Fix duration & download, then play the corrected copy.'; }
    updateVideoControls();
  }

  function showVideoChapters() {
    const root = $('#video-chapter-list'), duration = playerDuration();
    if (!duration) { root.textContent = 'Video length is still loading.'; root.hidden = false; return; }
    const interval = duration > 3600 ? 600 : duration > 600 ? 300 : 60;
    root.innerHTML = Array.from({length:Math.ceil(duration / interval)}, (_,index) => `<button type="button" data-video-jump="${index * interval}">${videoTime(index * interval)}</button>`).join('');
    root.hidden = false;
  }

  function captionTimestamp(seconds) {
    const ms = Math.round(seconds * 1000);
    return `${String(Math.floor(ms / 3600000)).padStart(2,'0')}:${String(Math.floor(ms % 3600000 / 60000)).padStart(2,'0')}:${String(Math.floor(ms % 60000 / 1000)).padStart(2,'0')}.${String(ms % 1000).padStart(3,'0')}`;
  }

  function setupCaptions(item) {
    const video = $('#local-video'), cc = $('#video-cc');
    video.querySelectorAll('track').forEach((track) => track.remove());
    if (localState.captionUrl) URL.revokeObjectURL(localState.captionUrl);
    localState.captionUrl = null;
    cc.disabled = !item.transcriptSegments?.length;
    cc.setAttribute('aria-pressed','false');
    cc.title = cc.disabled ? 'Transcribe this video to enable captions' : 'Show or hide transcript captions';
    if (cc.disabled) return;
    const cues = item.transcriptSegments.map((part,index) => `${index+1}\n${captionTimestamp(part.start)} --> ${captionTimestamp(part.end)}\n${part.text.replace(/-->/g,'→')}\n`).join('\n');
    localState.captionUrl = URL.createObjectURL(new Blob([`WEBVTT\n\n${cues}`],{type:'text/vtt'}));
    const track = document.createElement('track');
    track.kind='captions'; track.label='Transcript'; track.srclang='en'; track.src=localState.captionUrl;
    video.append(track);
  }

  async function setupVideoPlayer(item, file) {
    const video = $('#local-video'), id = item.id;
    localState.playerDuration = 0;
    video.playbackRate = 1; video.volume = 1; video.muted = false;
    $('#video-speed').value = '1'; $('#video-volume').value = '1'; $('#video-chapter-list').hidden = true;
    setupCaptions(item); updateVideoControls();
    if (/webm/i.test(file.type || item.type || item.name)) {
      try {
        const ms = await window.meetMediaFix.duration(file);
        if (localState.activeId === id && ms > 0) { localState.playerDuration = ms / 1000; updateVideoControls(); }
      } catch { /* The native player can still report duration. */ }
    }
  }

  async function repairLocalVideo() {
    const item = await getItem(localState.activeId);
    if (!item) return;
    const button = $('#repair-local-video'); button.disabled = true;
    $('#transcribe-status').textContent = 'Checking the full video length and rebuilding its duration…';
    try {
      const file = await getLocalFile(item);
      const result = await window.meetMediaFix.repair(file);
      if (!result.changed) { $('#transcribe-status').textContent = 'This WebM already has duration metadata. If the video still stops early, the source file may be incomplete.'; return; }
      const name = item.name.replace(/\.webm$/i,'') + '-seekable.webm';
      const url = URL.createObjectURL(result.blob), link = document.createElement('a');
      link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
      try {
        item.handle = null; item.blob = result.blob; item.name = name; item.size = result.blob.size;
        await putItem(item); await refreshLocal();
        $('#local-dialog-title').textContent = name;
        if (localState.activeUrl) URL.revokeObjectURL(localState.activeUrl);
        localState.activeUrl = URL.createObjectURL(result.blob);
        const video = $('#local-video'); video.pause(); video.src = localState.activeUrl; video.load();
        setupVideoPlayer(item, result.blob);
        $('#transcribe-status').textContent = `Corrected ${videoTime(result.durationMs / 1000)} video downloaded and ready to play here.`;
      } catch {
        $('#transcribe-status').textContent = 'Corrected video downloaded. Add that new file to the library to play it here later.';
      }
    } catch (error) { $('#transcribe-status').textContent = `Could not repair video: ${error.message}`; }
    finally { button.disabled = false; }
  }

  async function importLocal() {
    $('#import-local-input').click();
  }

  function worker() {
    if (localState.worker) return localState.worker;
    const instance = new Worker('./transcribe-worker.js', {type:'module'});
    instance.onmessage = ({data}) => {
      const call = localState.workerCalls.get(data.id);
      if (data.type === 'status') { $('#transcribe-status').textContent = data.message; return; }
      if (!call) return;
      localState.workerCalls.delete(data.id);
      data.type === 'error' ? call.reject(new Error(data.message)) : call.resolve(data.result);
    };
    instance.onerror = (error) => {
      for (const call of localState.workerCalls.values()) call.reject(new Error(error.message || 'Transcription model could not load.'));
      localState.workerCalls.clear(); instance.terminate(); localState.worker = null;
    };
    localState.worker = instance;
    return instance;
  }

  function callWorker(type, payload = {}, transfer = []) {
    const id = ++localState.callId;
    return new Promise((resolve, reject) => {
      localState.workerCalls.set(id, {resolve,reject});
      worker().postMessage({id,type,...payload}, transfer);
    });
  }

  function audioChunk(buffer, fromSeconds, toSeconds) {
    const rate = buffer.sampleRate;
    const length = Math.ceil((toSeconds - fromSeconds) * 16000);
    const channels = Array.from({length:buffer.numberOfChannels},(_,i) => buffer.getChannelData(i));
    const output = new Float32Array(length);
    for (let i=0;i<length;i++) {
      const position = (fromSeconds + i/16000) * rate;
      const left = Math.floor(position), fraction = position - left;
      let sample = 0;
      for (const channel of channels) sample += (channel[left] || 0) * (1-fraction) + (channel[left+1] || 0) * fraction;
      output[i] = sample / channels.length;
    }
    return output;
  }

  async function transcribeLocal() {
    if (localState.transcribing || !localState.activeId) return;
    const item = await getItem(localState.activeId);
    if (!item) return;
    localState.transcribing = true;
    $('#transcribe-local').disabled = true;
    let context;
    try {
      $('#transcribe-status').textContent = 'Reading audio from the recording…';
      const file = await getLocalFile(item);
      if (file.size > 900 * 1048576) throw new Error('This file is too large for browser transcription. Try a shorter recording.');
      context = new AudioContext();
      const buffer = await context.decodeAudioData(await file.arrayBuffer());
      if (!buffer.duration || !buffer.numberOfChannels) throw new Error('No audio track was found in this recording.');
      $('#transcribe-status').textContent = 'Loading the speech model. The first download may take a few minutes…';
      await callWorker('init');
      const step = 25, parts = [], segments = [], count = Math.ceil(buffer.duration / step);
      for (let i=0;i<count;i++) {
        $('#transcribe-status').textContent = `Transcribing section ${i+1} of ${count}…`;
        const audio = audioChunk(buffer, i*step, Math.min((i+1)*step,buffer.duration));
        const result = await callWorker('transcribe', {audio:audio.buffer}, [audio.buffer]);
        if (result?.trim()) { parts.push(result.trim()); segments.push({start:i*step,end:Math.min((i+1)*step,buffer.duration),text:result.trim()}); }
      }
      const transcript = parts.join('\n\n').trim();
      if (!transcript) throw new Error('No speech was recognized. Check that the recording includes meeting audio.');
      item.transcript = transcript;
      item.transcriptModel = 'Whisper Tiny';
      item.transcriptSegments = segments;
      await putItem(item);
      $('#local-transcript').textContent = transcript;
      $('#local-transcript').hidden = false;
      $('#download-local-transcript').hidden = false;
      $('#transcribe-local').textContent = 'Transcribe again';
      if (!$('#local-video').hidden) setupCaptions(item);
      $('#transcribe-status').textContent = 'Transcript saved in this browser.';
      await refreshLocal();
      toast('Transcript ready in your local library.');
    } catch (error) {
      $('#transcribe-status').textContent = `Transcription failed: ${error.message}`;
    } finally {
      if (context) await context.close().catch(()=>{});
      localState.transcribing = false;
      $('#transcribe-local').disabled = false;
    }
  }

  async function downloadTranscript() {
    const item = await getItem(localState.activeId);
    if (!item?.transcript) return;
    const content = `${item.name}\nLocal transcript · ${new Date(item.savedAt).toLocaleString()}\n\n${item.transcript}`;
    const url = URL.createObjectURL(new Blob([content],{type:'text/plain;charset=utf-8'}));
    const link = document.createElement('a'); link.href=url; link.download=`${safeName(item.name.replace(/\.[^.]+$/,''))}-transcript.txt`;link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }

  document.addEventListener('click', async (event) => {
    const open = event.target.closest('[data-local-open]');
    if (open) { await openLocal(open.dataset.localOpen); return; }
    const transcribe = event.target.closest('[data-local-transcribe]');
    if (transcribe) { await openAndTranscribe(transcribe.dataset.localTranscribe); return; }
    const remove = event.target.closest('[data-local-remove]');
    if (remove) { await deleteItem(remove.dataset.localRemove); await refreshLocal(); toast('Removed from this site’s list. The device file was not deleted.'); }
  });
  $('#import-local').addEventListener('click', importLocal);
  $('#import-local-input').addEventListener('change', async (event) => {
    let added = 0;
    for (const file of event.target.files) { try { await addRecording({name:file.name,blob:file}); added++; } catch (error) { toast(`Could not save ${file.name} in browser storage: ${error.message}`); } }
    event.target.value = '';
    if (added) toast(`${added} local file${added === 1 ? '' : 's'} added to the library.`);
  });
  $('#close-local-dialog').addEventListener('click', () => $('#local-dialog').close());
  $('#local-dialog').addEventListener('close', () => { for(const player of [$('#local-video'),$('#local-audio')]){player.pause();player.removeAttribute('src');player.load();}if(localState.activeUrl)URL.revokeObjectURL(localState.activeUrl);if(localState.captionUrl)URL.revokeObjectURL(localState.captionUrl);localState.activeUrl=null;localState.captionUrl=null;localState.activeId=null;localState.playerDuration=0; });
  $('#transcribe-local').addEventListener('click', transcribeLocal);
  $('#download-local-transcript').addEventListener('click', downloadTranscript);
  $('#repair-local-video').addEventListener('click', repairLocalVideo);
  const video = $('#local-video');
  ['timeupdate','loadedmetadata','durationchange','play','pause','ended','volumechange','seeked'].forEach((event) => video.addEventListener(event, updateVideoControls));
  $('#video-play').addEventListener('click', () => { if (video.paused) video.play().catch((error) => { $('#transcribe-status').textContent = `Could not play video: ${error.message}`; }); else video.pause(); });
  video.addEventListener('click', () => $('#video-play').click());
  $('#video-back').addEventListener('click', () => seekVideo(video.currentTime - 10));
  $('#video-forward').addEventListener('click', () => seekVideo(video.currentTime + 10));
  $('#video-seek').addEventListener('input', (event) => seekVideo(Number(event.target.value) / 1000 * playerDuration()));
  $('#video-mute').addEventListener('click', () => { video.muted = !video.muted; updateVideoControls(); });
  $('#video-volume').addEventListener('input', (event) => { video.volume = Number(event.target.value); video.muted = video.volume === 0; });
  $('#video-speed').addEventListener('change', (event) => { video.playbackRate = Number(event.target.value); });
  $('#video-fullscreen').addEventListener('click', () => { const shell=$('#local-player-shell'); if (document.fullscreenElement) document.exitFullscreen(); else shell.requestFullscreen?.(); });
  $('#video-chapters').addEventListener('click', () => { const root=$('#video-chapter-list'); if (root.hidden) showVideoChapters(); else root.hidden=true; });
  $('#video-chapter-list').addEventListener('click', (event) => { const jump=event.target.closest('[data-video-jump]'); if (jump) { seekVideo(Number(jump.dataset.videoJump)); $('#video-chapter-list').hidden=true; } });
  $('#video-cc').addEventListener('click', () => { const track=video.textTracks[0]; if (!track) return; const show=track.mode !== 'showing'; track.mode=show?'showing':'disabled'; $('#video-cc').setAttribute('aria-pressed',String(show)); });
  window.meetLocalLibrary = {addRecording,refreshLocal,openAndTranscribe};
  refreshLocal();
})();
