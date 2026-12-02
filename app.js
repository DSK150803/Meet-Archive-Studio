const SCOPES = [
  'https://www.googleapis.com/auth/calendar.events.readonly',
  'https://www.googleapis.com/auth/meetings.space.settings',
  'https://www.googleapis.com/auth/meetings.space.readonly'
].join(' ');

const state = { token: null, tokenExpires: 0, email: '', events: [], records: [], recorder: null, stream: null, screenStream: null, micStream: null, hasSharedAudio: false, floatingWindow: null, mixContext: null, writable: null, fileHandle: null, chunks: [], writeChain: Promise.resolve(), timer: null, startedAt: 0, clientId: localStorage.getItem('meetArchiveClientId') || '' };
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const hasToken = () => !!state.token && Date.now() < state.tokenExpires - 60_000;
const month = (date) => new Date(date).toLocaleString(undefined, {month:'short'});
const day = (date) => new Date(date).getDate();
const formatDate = (date) => new Date(date).toLocaleString(undefined, {dateStyle:'medium',timeStyle:'short'});
const safeName = (name) => (name || 'meeting').replace(/[^a-z0-9 _-]/gi,'').trim().replace(/\s+/g,'-').slice(0,80) || 'meeting';
const recordingDate = (date) => [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
const recordingSequenceKey = (base,date) => `meetRecordingSequence:${date}:${base.toLowerCase()}`;

function noteRecordingName(name) {
  const match = /^(.*)-(\d{4}-\d{2}-\d{2})-(\d+)\.webm$/i.exec(name || '');
  if (!match) return;
  const key = recordingSequenceKey(match[1],match[2]);
  const number = Number(match[3]);
  if (Number.isSafeInteger(number) && number > Number(localStorage.getItem(key) || 0)) localStorage.setItem(key,String(number));
}

function reserveRecordingName() {
  const base = safeName($('#capture-name').value), date = recordingDate(new Date());
  const key = recordingSequenceKey(base,date);
  const previous = Number(localStorage.getItem(key) || 0);
  const number = (Number.isSafeInteger(previous) && previous >= 0 ? previous : 0) + 1;
  localStorage.setItem(key,String(number));
  return {key,number,filename:`${base}-${date}-${String(number).padStart(2,'0')}.webm`};
}

window.meetRecordingNames = {note:noteRecordingName};

function toast(message) {
  const el = $('#toast'); el.textContent = message; el.classList.add('show');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 4600);
}

function navigate(view) {
  $$('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${view}`));
  $$('.nav-link[data-view]').forEach((el) => el.classList.toggle('active', el.dataset.view === view));
  $('#crumb-title').textContent = ({home:'Overview',capture:'Record locally',upcoming:'Upcoming Meets',library:'Meeting library',setup:'Google setup'})[view] || 'Overview';
  history.replaceState(null,'',`#${view}`); window.scrollTo({top:0,behavior:'smooth'});
}

function updateConnection() {
  const connected = hasToken();
  $('#account-pill').textContent = connected ? (state.email || 'Google connected') : 'Google not connected';
  $('#account-pill').classList.toggle('connected',connected);
  $('#connect-top').textContent = connected ? 'Refresh access' : 'Connect Google';
  $('#disconnect-google').hidden = !connected && !state.clientId;
}

function connectGoogle() {
  const id = ($('#client-id').value || state.clientId).trim();
  if (!/^\d+-[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(id)) { navigate('setup'); toast('Enter a valid Google OAuth web client ID first.'); return; }
  if (!window.google?.accounts?.oauth2) { toast('Google sign-in has not loaded. Open this site directly in a browser and try again.'); return; }
  state.clientId = id; localStorage.setItem('meetArchiveClientId',id);
  const client = google.accounts.oauth2.initTokenClient({
    client_id:id, scope:SCOPES,
    callback:async (response) => {
      if (response.error) { toast(`Google connection failed: ${response.error}`); return; }
      if (!google.accounts.oauth2.hasGrantedAllScopes(response, ...SCOPES.split(' '))) { toast('The requested Google permissions were not granted.'); return; }
      state.token = response.access_token;
      state.tokenExpires = Date.now() + Number(response.expires_in || 3600)*1000;
      try { const profile = await googleRequest('https://www.googleapis.com/oauth2/v3/userinfo'); state.email = profile.email || ''; } catch { state.email = ''; }
      updateConnection(); toast('Google connected for this browser session.');
      Promise.allSettled([loadUpcoming(),loadLibrary()]);
    },
    error_callback:(error) => toast(error.type === 'popup_closed' ? 'Google sign-in was closed.' : 'Google sign-in could not open. Try this site in a new browser tab.')
  });
  client.requestAccessToken({prompt:'consent'});
}

async function googleRequest(url, options = {}) {
  if (!hasToken()) throw new Error('Google access expired. Please connect again.');
  const response = await fetch(url,{...options,headers:{Authorization:`Bearer ${state.token}`,'Content-Type':'application/json',...(options.headers||{})}});
  let body; try { body = await response.json(); } catch { body = {}; }
  if (!response.ok) throw new Error(body.error?.message || `Google API returned ${response.status}.`);
  return body;
}

function eventMeetUrl(event) {
  const candidate = event.hangoutLink || event.conferenceData?.entryPoints?.find((p)=>p.entryPointType==='video')?.uri || '';
  try { const url = new URL(candidate); return url.hostname === 'meet.google.com' ? url.href : ''; } catch { return ''; }
}
function codeFromMeetUrl(url) { try { return new URL(url).pathname.split('/').filter(Boolean)[0] || ''; } catch { return ''; } }

async function loadUpcoming() {
  const root = $('#upcoming-list');
  if (!hasToken()) { root.innerHTML = emptyHtml('Connect Google to see your upcoming Meets.','Your primary Google Calendar will appear here.','setup'); return; }
  root.innerHTML = emptyHtml('Loading your Calendar…','');
  try {
    let events = [], pageToken = '', pages = 0;
    const now = new Date(), end = new Date(now.getTime()+30*86400000);
    do {
      const q = new URLSearchParams({timeMin:now.toISOString(),timeMax:end.toISOString(),singleEvents:'true',orderBy:'startTime',maxResults:'250'});
      if (pageToken) q.set('pageToken',pageToken);
      const data = await googleRequest(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${q}`);
      events.push(...(data.items||[])); pageToken = data.nextPageToken || ''; pages++;
    } while (pageToken && pages < 4);
    const seen = new Set();
    state.events = events.filter((event) => event.status !== 'cancelled' && eventMeetUrl(event)).map((event) => ({...event,meetUrl:eventMeetUrl(event)})).filter((event) => { const key=`${event.id}:${event.start?.dateTime||event.start?.date}`; if(seen.has(key))return false;seen.add(key);return true; });
    $('#upcoming-count').textContent = state.events.length;
    $('#enable-all').disabled = !state.events.length;
    renderUpcoming();
  } catch (error) { root.innerHTML = emptyHtml('Could not load Calendar.',error.message,'setup'); }
}

function emptyHtml(title, detail, action) {
  return `<div class="empty-card"><div class="empty-icon">✦</div><h3>${escapeHtml(title)}</h3><p>${escapeHtml(detail)}</p>${action ? `<button class="text-button" data-go="${action}">Open Google setup ↗</button>` : ''}</div>`;
}

function renderUpcoming() {
  const root = $('#upcoming-list');
  if (!state.events.length) { root.innerHTML=emptyHtml('No upcoming Meet calls found.','Meet links on your primary calendar for the next 30 days will show here.'); return; }
  root.innerHTML = state.events.map((event,index) => {
    const date = event.start?.dateTime || event.start?.date;
    return `<article class="meeting-card"><div class="meeting-date"><strong>${day(date)}</strong><span>${month(date)}</span></div><div class="meeting-info"><h3>${escapeHtml(event.summary||'Untitled meeting')}</h3><p>${escapeHtml(formatDate(date))} · ${escapeHtml(event.organizer?.email||'Organizer unknown')}</p><div class="status-line" id="event-status-${index}">${event.organizer?.self ? 'Organizer · settings available to check' : 'Guest · only the organizer can enable Meet settings'}</div></div><div class="meeting-actions"><a class="mini-button" href="${escapeHtml(event.meetUrl)}" target="_blank" rel="noopener noreferrer">Open Meet ↗</a><button class="mini-button primary" data-enable="${index}" ${event.organizer?.self ? '' : 'disabled'}>Enable recording + transcript</button></div></article>`;
  }).join('');
}

async function confirmEnable(count) {
  const dialog = $('#confirm-dialog');
  $('#confirm-text').textContent = count === 1 ? 'This will ask Google Meet to start recording and transcription automatically for this meeting space when an eligible participant joins. Everyone in the call will see Google’s recording notice.' : `This will enable recording and transcription for up to ${count} distinct meeting spaces you organize. Google will notify participants when recording starts.`;
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), {once:true}));
}

async function enableSpace(event) {
  const code = codeFromMeetUrl(event.meetUrl);
  if (!/^[a-z]+-[a-z]+-[a-z]+$/i.test(code)) throw new Error('Invalid Meet link.');
  const space = await googleRequest(`https://meet.googleapis.com/v2/spaces/${encodeURIComponent(code)}`);
  if (!/^spaces\/[A-Za-z0-9_-]+$/.test(space.name||'')) throw new Error('Google did not return a valid meeting space.');
  const config = {artifactConfig:{
    recordingConfig:{autoRecordingGeneration:'ON'},
    transcriptionConfig:{autoTranscriptionGeneration:'ON'}
  }};
  await googleRequest(`https://meet.googleapis.com/v2/${space.name}?updateMask=config.artifactConfig.recordingConfig.autoRecordingGeneration,config.artifactConfig.transcriptionConfig.autoTranscriptionGeneration`,{method:'PATCH',body:JSON.stringify({name:space.name,config})});
}

async function enableEvents(indexes) {
  if (!hasToken()) { toast('Connect Google first.'); navigate('setup'); return; }
  const selected = indexes.map((i)=>state.events[i]).filter((event)=>event?.organizer?.self);
  const byCode = [...new Map(selected.map((event)=>[codeFromMeetUrl(event.meetUrl),event])).values()];
  if (!byCode.length) { toast('Only meetings you organize can be changed.'); return; }
  if (!await confirmEnable(byCode.length)) return;
  let success=0, failed=0;
  for (const event of byCode) {
    const matching = state.events.map((item,i)=>[item,i]).filter(([item])=>codeFromMeetUrl(item.meetUrl)===codeFromMeetUrl(event.meetUrl));
    matching.forEach(([,i])=>{ const el=$(`#event-status-${i}`);if(el){el.textContent='Updating Meet settings…';el.className='status-line';} });
    try { await enableSpace(event); success++; matching.forEach(([,i])=>{const el=$(`#event-status-${i}`);if(el){el.textContent='Auto recording + transcript enabled';el.className='status-line good';}}); }
    catch (error) { failed++; matching.forEach(([,i])=>{const el=$(`#event-status-${i}`);if(el){el.textContent=`Could not enable: ${error.message}`;el.className='status-line bad';}}); }
  }
  toast(`${success} meeting space${success===1?'':'s'} enabled${failed?`; ${failed} could not be changed`:''}.`);
}

async function listAll(url, key, maxPages=3) {
  let results=[],token='',pages=0;
  do { const q = new URL(url); q.searchParams.set('pageSize','100'); if(token) q.searchParams.set('pageToken',token); const data=await googleRequest(q.href);results.push(...(data[key]||[]));token=data.nextPageToken||'';pages++; } while(token && pages<maxPages);
  return results;
}

async function loadLibrary() {
  const root=$('#library-list');
  if(!hasToken()){root.innerHTML=emptyHtml('Connect Google to see your meeting library.','Recent conferences you organized will appear here.','setup');return;}
  root.innerHTML=emptyHtml('Loading meeting history…','');
  try { state.records=await listAll('https://meet.googleapis.com/v2/conferenceRecords','conferenceRecords',2); renderLibrary(); }
  catch(error){root.innerHTML=emptyHtml('Could not load Meet history.',error.message,'setup');}
}

function renderLibrary() {
  const root=$('#library-list');
  if(!state.records.length){root.innerHTML=emptyHtml('No recent organized meetings.','Google Meet lists recent conferences organized by your account here.');return;}
  root.innerHTML=state.records.map((record,index)=>`<article class="meeting-card"><div class="meeting-date"><strong>${day(record.startTime)}</strong><span>${month(record.startTime)}</span></div><div class="meeting-info"><h3>Meeting on ${escapeHtml(new Date(record.startTime).toLocaleDateString())}</h3><p>${escapeHtml(formatDate(record.startTime))} · ${record.endTime?'Ended':'In progress'}</p><div class="status-line" id="record-status-${index}">Select “View files” to check Google’s artifacts.</div></div><div class="meeting-actions" id="record-actions-${index}"><button class="mini-button primary" data-files="${index}">View files</button></div></article>`).join('');
}

async function loadFiles(index) {
  const record=state.records[index], status=$(`#record-status-${index}`), actions=$(`#record-actions-${index}`);
  if(!record || !/^conferenceRecords\/[A-Za-z0-9_-]+$/.test(record.name||''))return;
  status.textContent='Checking Google Meet files…';status.className='status-line';
  const base=`https://meet.googleapis.com/v2/${record.name}`;
  const results=await Promise.allSettled([listAll(`${base}/recordings`,'recordings'),listAll(`${base}/transcripts`,'transcripts')]);
  const recordings=results[0].status==='fulfilled'?results[0].value:[];
  const transcripts=results[1].status==='fulfilled'?results[1].value:[];
  if(results.every((r)=>r.status==='rejected')){status.textContent=`Could not read files: ${results[0].reason.message}`;status.className='status-line bad';return;}
  status.textContent=`${recordings.length} recording${recordings.length===1?'':'s'} · ${transcripts.length} transcript${transcripts.length===1?'':'s'}`;
  const buttons=[];
  for(const recording of recordings){const url=recording.driveDestination?.exportUri;if(url && /^https:\/\//.test(url))buttons.push(`<a class="mini-button" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open recording ↗</a>`);}
  transcripts.forEach((transcript,i)=>{if(/^conferenceRecords\/[A-Za-z0-9_-]+\/transcripts\/[A-Za-z0-9_-]+$/.test(transcript.name||''))buttons.push(`<button class="mini-button" data-transcript="${index}:${i}">Download transcript ${transcripts.length>1?i+1:''}</button>`);});
  actions.innerHTML=buttons.join('')||'<span class="status-line">No finished files yet</span>';
  record.transcripts=transcripts;
}

async function downloadTranscript(recordIndex, transcriptIndex) {
  const transcript=state.records[recordIndex]?.transcripts?.[transcriptIndex];if(!transcript)return;
  try {
    const entries=await listAll(`https://meet.googleapis.com/v2/${transcript.name}/entries`,'transcriptEntries',20);
    const lines=entries.map((entry)=>`[${new Date(entry.startTime).toLocaleTimeString()}] ${entry.participant||'Speaker'}: ${entry.text||''}`);
    const text=`Google Meet transcript\n${formatDate(state.records[recordIndex].startTime)}\n\n${lines.join('\n\n')}`;
    const link=document.createElement('a');link.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));link.download=`meet-transcript-${new Date(state.records[recordIndex].startTime).toISOString().slice(0,10)}.txt`;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    toast(`${entries.length} transcript entries saved to your device.`);
  } catch(error){toast(`Transcript download failed: ${error.message}`);}
}

function tickTimer(){const total=Math.floor((Date.now()-state.startedAt)/1000);$('#recording-timer').textContent=[Math.floor(total/3600),Math.floor(total%3600/60),total%60].map((n)=>String(n).padStart(2,'0')).join(':');syncFloatingMic();}

function updateFloatingControl() {
  const button=$('#floating-mic');
  const supported=!!window.documentPictureInPicture?.requestWindow;
  const recording=state.recorder?.state==='recording';
  const micAvailable=recording && state.micStream?.getAudioTracks()[0]?.readyState==='live';
  const open=!!state.floatingWindow && !state.floatingWindow.closed;
  button.disabled=!supported || (!micAvailable && !open);
  button.setAttribute('aria-expanded',String(open));
  button.textContent=open?'Close floating mic':'Float mic ↗';
  button.title=!supported?'Floating mic control needs a supported desktop browser such as Chrome.':micAvailable || open?'Keep the mic switch visible over other tabs.':'Include your microphone and start recording to use floating controls.';
}

function syncFloatingMic() {
  const pip=state.floatingWindow;
  if (!pip || pip.closed) return;
  const track=state.micStream?.getAudioTracks()[0];
  const ready=state.recorder?.state==='recording' && track?.readyState==='live';
  const micOn=!!ready && track.enabled;
  const button=pip.document.getElementById('pip-toggle');
  if (!button) return;
  button.disabled=!ready;
  button.classList.toggle('is-muted',!micOn);
  button.setAttribute('aria-pressed',String(micOn));
  button.setAttribute('aria-label',micOn?'Turn microphone off':'Turn microphone on');
  pip.document.getElementById('pip-status').textContent=ready?(micOn?'Mic on':'Mic muted'):'Mic unavailable';
  pip.document.getElementById('pip-timer').textContent=$('#recording-timer').textContent;
  pip.document.getElementById('pip-note').textContent=state.hasSharedAudio?'Shared tab audio continues.':'No shared tab audio.';
}

function closeFloatingMic() {
  const pip=state.floatingWindow;
  state.floatingWindow=null;
  if (pip && !pip.closed) pip.close();
  updateFloatingControl();
}

async function toggleFloatingMic() {
  if (state.floatingWindow && !state.floatingWindow.closed) { closeFloatingMic(); return; }
  if (state.recorder?.state!=='recording' || !state.micStream?.getAudioTracks()[0] || !window.documentPictureInPicture?.requestWindow) return;
  let pip=null;
  try {
    pip=await window.documentPictureInPicture.requestWindow({width:250,height:178,disallowReturnToOpener:true});
    pip.document.title='Meet Archive mic control';
    pip.document.head.innerHTML='<meta name="viewport" content="width=device-width, initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;background:#171b24;color:#f6f8fa;font:700 12px system-ui,sans-serif}.panel{padding:14px}.top{display:flex;justify-content:space-between;align-items:center;color:#b9c4cf;font-size:10px;letter-spacing:1px}.close{border:0;background:transparent;color:#cbd5df;font-size:18px;cursor:pointer}.middle{display:flex;align-items:center;gap:13px;margin-top:13px}.mic{display:grid;place-items:center;width:58px;height:58px;border:0;border-radius:12px;background:#f08371;color:#182033;cursor:pointer}.mic.is-muted{background:#f5dcd8;color:#9d2f27}.mic:disabled{opacity:.55;cursor:not-allowed}.mic svg{width:28px;height:28px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}.mic svg rect{fill:currentColor;stroke:none}.mic .mic-slash{display:none}.mic.is-muted .mic-slash{display:block}.status{font-size:16px}.timer{color:#f08371;font-variant-numeric:tabular-nums;margin-top:4px}.note{font-size:10px;font-weight:400;color:#b9c4cf;margin-top:9px}</style>';
    pip.document.body.innerHTML=`<div class="panel"><div class="top"><span>MEET ARCHIVE · REC</span><button id="pip-close" class="close" type="button" aria-label="Close floating mic">×</button></div><div class="middle"><button id="pip-toggle" class="mic is-muted" type="button" aria-pressed="false" aria-label="Turn microphone on">${$('#toggle-microphone').innerHTML}</button><div><div id="pip-status" class="status">Mic muted</div><div id="pip-timer" class="timer">00:00:00</div></div></div><div id="pip-note" class="note"></div></div>`;
    state.floatingWindow=pip;
    pip.document.getElementById('pip-toggle').addEventListener('click',toggleMicrophone);
    pip.document.getElementById('pip-close').addEventListener('click',closeFloatingMic);
    pip.addEventListener('pagehide',()=>{if(state.floatingWindow===pip){state.floatingWindow=null;updateFloatingControl();}},{once:true});
    updateFloatingControl();syncFloatingMic();
  } catch (error) { if(pip && !pip.closed)pip.close();state.floatingWindow=null;updateFloatingControl();toast(`Could not open floating mic control: ${error.message}`); }
}

function updateMicControl() {
  const button=$('#toggle-microphone');
  const track=state.micStream?.getAudioTracks()[0];
  const available=state.recorder?.state==='recording' && track?.readyState==='live';
  button.disabled=!available;
  button.classList.toggle('is-muted',!available || !track.enabled);
  button.setAttribute('aria-pressed',String(!!available && track.enabled));
  updateFloatingControl();syncFloatingMic();
  if (!available) {
    const label=state.recorder?.state==='recording'
      ? (track?.readyState==='ended'?'Microphone disconnected':'Microphone was not included in this recording')
      : 'Microphone control is available once recording starts';
    button.setAttribute('aria-label',label);
    button.title=label;
    if (state.recorder?.state==='recording' && track?.readyState==='ended') $('#capture-status').textContent=state.hasSharedAudio?'Microphone disconnected. Shared tab audio is still recording.':'Microphone disconnected. No audio is currently being recorded.';
    return;
  }
  const micOn=track.enabled;
  const label=micOn?'Turn microphone off':'Turn microphone on';
  button.setAttribute('aria-label',label);
  button.title=label;
  $('#capture-status').textContent=state.hasSharedAudio
    ? (micOn?'Recording shared audio and your microphone.':'Microphone muted. Shared tab audio is still recording.')
    : (micOn?'Recording microphone only. The video or meeting sound is absent.':'Microphone muted. No shared audio is available, so this part of the recording is silent.');
}

function toggleMicrophone() {
  const track=state.micStream?.getAudioTracks()[0];
  if (state.recorder?.state!=='recording' || track?.readyState!=='live') return;
  track.enabled=!track.enabled;
  updateMicControl();
}

function stopCaptureTracks(...streams) {
  for (const stream of streams) stream?.getTracks().forEach((track) => track.stop());
}

async function mixCaptureAudio(screenStream, micStream) {
  const audioStreams = [screenStream, micStream].filter((stream) => stream?.getAudioTracks().length);
  if (!audioStreams.length) throw new Error('No audio was available. Share tab audio or turn on the microphone and try again.');
  if (audioStreams.length === 1) return {track:audioStreams[0].getAudioTracks()[0],context:null};
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) throw new Error('This browser cannot combine tab audio with your microphone. Try current Chrome or Edge.');
  const context = new AudioContextClass();
  try {
    const destination = context.createMediaStreamDestination();
    for (const stream of audioStreams) {
      const source = context.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
      source.connect(destination);
    }
    await context.resume();
    return {track:destination.stream.getAudioTracks()[0],context};
  } catch (error) { await context.close(); throw error; }
}

async function startRecording(){
  if(state.recorder)return;
  if(!navigator.mediaDevices?.getDisplayMedia || !window.MediaRecorder){toast('This browser does not support screen recording. Try current Chrome or Edge on a computer.');return;}
  const reservation = reserveRecordingName();
  let writable=null,fileHandle=null,filename=reservation.filename;
  const autoTranscribe = $('#auto-transcribe').checked;
  const includeMic = $('#include-microphone').checked;
  let screenStream=null,micStream=null,mixContext=null;
  $('#start-recording').disabled=true;
  $('#include-microphone').disabled=true;
  $('#auto-transcribe').disabled=true;
  $('#capture-status').textContent=includeMic?'Choose a file and video or Meet tab, then allow microphone access.':'Choose a file, then select the video or Meet tab with audio enabled.';
  try {
    if(window.showSaveFilePicker){fileHandle=await window.showSaveFilePicker({suggestedName:filename,types:[{description:'WebM video',accept:{'video/webm':['.webm']}}]});filename=fileHandle.name || filename;writable=await fileHandle.createWritable();}
    screenStream=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:30},audio:true});
    if(includeMic){
      if(!navigator.mediaDevices.getUserMedia)throw new Error('Microphone capture is not available in this browser.');
      try{micStream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false});}
      catch(error){if(error.name==='NotAllowedError')throw new Error('Microphone access was denied. Allow it in browser settings, or turn off Include my microphone and try again.');throw error;}
      micStream.getAudioTracks().forEach((track)=>{track.enabled=false;});
    }
    const hasSharedAudio=screenStream.getAudioTracks().length>0;
    const {track:audioTrack,context}=await mixCaptureAudio(screenStream,micStream);mixContext=context;
    const stream=new MediaStream([...screenStream.getVideoTracks(),audioTrack]);
    const mime=['video/webm;codecs=vp9,opus','video/webm;codecs=vp8,opus','video/webm'].find((type)=>MediaRecorder.isTypeSupported(type))||'';
    const recorder=new MediaRecorder(stream,mime?{mimeType:mime}:{ });
    state.stream=stream;state.screenStream=screenStream;state.micStream=micStream;state.hasSharedAudio=hasSharedAudio;state.mixContext=mixContext;state.recorder=recorder;state.writable=writable;state.fileHandle=fileHandle;state.chunks=[];state.writeChain=Promise.resolve();state.startedAt=Date.now();
    micStream?.getAudioTracks()[0]?.addEventListener('ended',updateMicControl,{once:true});
    recorder.ondataavailable=(event)=>{if(!event.data?.size)return;if(state.writable){state.writeChain=state.writeChain.then(()=>state.writable.write(event.data));}else state.chunks.push(event.data);};
    recorder.onerror=(event)=>toast(`Recording error: ${event.error?.message||'Unknown error'}`);
    recorder.onstop=async()=>{
      const recordedDurationMs = Date.now() - state.startedAt;
      closeFloatingMic();
      updateMicControl();$('#capture-status').textContent='Saving recording…';
      clearInterval(state.timer);stopCaptureTracks(state.stream,state.screenStream,state.micStream);if(state.mixContext)await state.mixContext.close().catch(()=>{});
      let savedItem = null;
      try {
        await state.writeChain;
        if (state.writable) {
          await state.writable.close();
          try {
            const original = await state.fileHandle.getFile();
            const repaired = await window.meetMediaFix.repair(original, recordedDurationMs);
            if (repaired.changed) {
              const finalized = await state.fileHandle.createWritable();
              await finalized.write(repaired.blob);
              await finalized.close();
            }
          } catch (error) { toast(`Recording saved, but its seek bar could not be finalized: ${error.message}`); }
          try { savedItem = await window.meetLocalLibrary?.addRecording({name:filename,handle:state.fileHandle,savedAt:Date.now()}); }
          catch { toast('Recording saved. Import it into the library if it does not appear.'); }
        } else if (state.chunks.length) {
          let blob = new Blob(state.chunks,{type:mime||'video/webm'});
          try { blob = (await window.meetMediaFix.repair(blob, recordedDurationMs)).blob; }
          catch (error) { toast(`Recording saved, but its seek bar could not be finalized: ${error.message}`); }
          const link = document.createElement('a'); link.href=URL.createObjectURL(blob); link.download=filename; link.click();
          setTimeout(()=>URL.revokeObjectURL(link.href),60000);
          try { savedItem = await window.meetLocalLibrary?.addRecording({name:filename,blob,savedAt:Date.now()}); }
          catch { toast('Recording downloaded. Import it into the library if it does not appear.'); }
        }
      } catch(error) { toast(`Could not finish saving: ${error.message}`); }
      state.recorder=null;state.stream=null;state.screenStream=null;state.micStream=null;state.hasSharedAudio=false;state.mixContext=null;state.writable=null;state.fileHandle=null;state.chunks=[];updateMicControl();$('#start-recording').disabled=false;$('#stop-recording').disabled=true;$('#include-microphone').disabled=false;$('#auto-transcribe').disabled=false;$('#recording-state').textContent='Ready to record';$('#recording-state').classList.remove('live');$('#recording-timer').classList.remove('live');$('#capture-status').textContent='Select tab audio to capture the video or meeting sound. Include your microphone to add your voice.';
      if (savedItem) {
        if (autoTranscribe) {
          navigate('library'); toast('Recording saved. Starting transcription on this device…');
          try { await window.meetLocalLibrary.openAndTranscribe(savedItem.id); }
          catch (error) { toast(`Recording saved, but transcription could not start: ${error.message}`); }
        } else toast('Recording saved in your library. You can transcribe it later.');
      }
    };
    screenStream.getVideoTracks()[0].addEventListener('ended',()=>{if(recorder.state!=='inactive')recorder.stop();},{once:true});
    recorder.start(1000);state.timer=setInterval(tickTimer,1000);tickTimer();$('#start-recording').disabled=true;$('#stop-recording').disabled=false;$('#recording-state').textContent='Recording';$('#recording-state').classList.add('live');$('#recording-timer').classList.add('live');
    updateMicControl();
    if(!includeMic)$('#capture-status').textContent='Recording shared audio. Microphone was not included.';
    if(!hasSharedAudio)toast('No shared audio. Turn on the mic button when you want to speak; the recording is silent while it is muted.');
  }catch(error){if(Number(localStorage.getItem(reservation.key))===reservation.number)localStorage.setItem(reservation.key,String(reservation.number-1));stopCaptureTracks(screenStream,micStream);if(mixContext)await mixContext.close().catch(()=>{});if(writable){try{await writable.abort();}catch{}}state.recorder=null;state.stream=null;state.screenStream=null;state.micStream=null;state.hasSharedAudio=false;state.mixContext=null;state.writable=null;state.fileHandle=null;updateMicControl();$('#start-recording').disabled=false;$('#include-microphone').disabled=false;$('#auto-transcribe').disabled=false;$('#capture-status').textContent='Select tab audio to capture the video or meeting sound. Include your microphone to add your voice.';if(error.name!=='AbortError'&&error.name!=='NotAllowedError')toast(`Could not start recording: ${error.message}`);}
}

function stopRecording(){if(state.recorder && state.recorder.state!=='inactive')state.recorder.stop();}

document.addEventListener('click',(event)=>{
  const view=event.target.closest('[data-view],[data-go]');if(view){navigate(view.dataset.view||view.dataset.go);return;}
  const enable=event.target.closest('[data-enable]');if(enable){enableEvents([Number(enable.dataset.enable)]);return;}
  const files=event.target.closest('[data-files]');if(files){loadFiles(Number(files.dataset.files));return;}
  const transcript=event.target.closest('[data-transcript]');if(transcript){const [recordIndex,transcriptIndex]=transcript.dataset.transcript.split(':').map(Number);downloadTranscript(recordIndex,transcriptIndex);}
});
$('#connect-top').addEventListener('click',connectGoogle);
$('#connect-google').addEventListener('click',connectGoogle);
$('#save-client').addEventListener('click',()=>{const id=$('#client-id').value.trim();if(!/^\d+-[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(id)){toast('Enter a valid Google OAuth web client ID.');return;}state.clientId=id;localStorage.setItem('meetArchiveClientId',id);toast('Client ID saved in this browser.');updateConnection();});
$('#disconnect-google').addEventListener('click',()=>{if(state.token && window.google?.accounts?.oauth2)google.accounts.oauth2.revoke(state.token,()=>{});state.token=null;state.tokenExpires=0;state.email='';state.clientId='';state.events=[];state.records=[];localStorage.removeItem('meetArchiveClientId');$('#client-id').value='';$('#upcoming-count').textContent='0';updateConnection();renderUpcoming();renderLibrary();toast('Google access and local setup cleared.');});
$('#refresh-upcoming').addEventListener('click',loadUpcoming);
$('#refresh-library').addEventListener('click',loadLibrary);
$('#enable-all').addEventListener('click',()=>enableEvents(state.events.map((_,i)=>i)));
$('#copy-origin').addEventListener('click',async()=>{await navigator.clipboard.writeText(location.origin);toast('Site origin copied.');});
$('#start-recording').addEventListener('click',startRecording);
$('#stop-recording').addEventListener('click',stopRecording);
$('#toggle-microphone').addEventListener('click',toggleMicrophone);
$('#floating-mic').addEventListener('click',toggleFloatingMic);
$('#auto-transcribe').checked = localStorage.getItem('meetAutoTranscribe') !== 'false';
$('#auto-transcribe').addEventListener('change',(event)=>localStorage.setItem('meetAutoTranscribe',String(event.target.checked)));
$('#include-microphone').checked = localStorage.getItem('meetIncludeMicrophone') !== 'false';
$('#include-microphone').addEventListener('change',(event)=>localStorage.setItem('meetIncludeMicrophone',String(event.target.checked)));
updateMicControl();
$('#site-origin').textContent=location.origin;
$('#client-id').value=state.clientId;
updateConnection();loadUpcoming();loadLibrary();
navigate(['home','capture','upcoming','library','setup'].includes(location.hash.slice(1))?location.hash.slice(1):'home');
