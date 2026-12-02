import {pipeline} from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.1';

let transcriber = null;

self.onmessage = async ({data}) => {
  const {id,type} = data;
  try {
    if (type === 'init') {
      if (!transcriber) {
        const progress_callback = (event) => {
          if (event.status === 'progress') {
            const percent = Math.round(event.progress ?? (event.total ? 100 * event.loaded / event.total : 0));
            self.postMessage({id,type:'status',message:`Downloading speech model… ${percent}%`});
          } else if (event.status === 'initiate') {
            self.postMessage({id,type:'status',message:'Loading speech model…'});
          }
        };
        const model = 'onnx-community/whisper-tiny';
        try {
          transcriber = await pipeline('automatic-speech-recognition',model,{device:self.navigator.gpu?'webgpu':'wasm',progress_callback});
        } catch (gpuError) {
          if (!self.navigator.gpu) throw gpuError;
          self.postMessage({id,type:'status',message:'Trying CPU transcription…'});
          transcriber = await pipeline('automatic-speech-recognition',model,{device:'wasm',progress_callback});
        }
      }
      self.postMessage({id,type:'result',result:'ready'});
    } else if (type === 'transcribe') {
      if (!transcriber) throw new Error('The speech model has not loaded.');
      const output = await transcriber(new Float32Array(data.audio),{task:'transcribe'});
      self.postMessage({id,type:'result',result:output.text || ''});
    }
  } catch (error) {
    self.postMessage({id,type:'error',message:error?.message || 'Transcription failed.'});
  }
};
