export class AudioProcessor {
  constructor() {
    this.audioContext = null;
    this.mediaStream = null;
    this.sourceNode = null;
    this.analyser = null;
    this.dataArray = null;
    this.analysisNodes = [];
    this.isCapturing = false;
  }

  async init() {
    this.audioContext = new (window.AudioContext || window.webkitAudioContext)({
      sampleRate: 48000,
      latencyHint: 'interactive'
    });
    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }
  }

  async startCapture() {
    if (!this.audioContext) {
      await this.init();
    }

    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        sampleRate: 48000,
        channelCount: 1,
        latency: 0
      },
      video: false
    });

    this.sourceNode = this.audioContext.createMediaStreamSource(this.mediaStream);

    this.analyser = this.audioContext.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.4;
    this.dataArray = new Uint8Array(this.analyser.frequencyBinCount);

    const highpass = this.audioContext.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 80;
    highpass.Q.value = 0.7;
    this.analysisNodes.push(highpass);

    const lowpass = this.audioContext.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 8000;
    lowpass.Q.value = 0.7;
    this.analysisNodes.push(lowpass);

    const peakFilter = this.audioContext.createBiquadFilter();
    peakFilter.type = 'peaking';
    peakFilter.frequency.value = 1500;
    peakFilter.Q.value = 0.6;
    peakFilter.gain.value = 2;
    this.analysisNodes.push(peakFilter);

    let lastNode = this.sourceNode;
    this.analysisNodes.forEach(node => {
      lastNode.connect(node);
      lastNode = node;
    });
    lastNode.connect(this.analyser);

    this.isCapturing = true;
    return this.mediaStream;
  }

  getVolumeLevel() {
    if (!this.analyser || !this.dataArray) return 0;
    this.analyser.getByteFrequencyData(this.dataArray);

    let sum = 0;
    let voicedBins = 0;
    const startBin = Math.floor(100 / (48000 / this.analyser.fftSize));
    const endBin = Math.floor(4000 / (48000 / this.analyser.fftSize));

    for (let i = startBin; i < endBin; i++) {
      const val = this.dataArray[i];
      if (val > 30) {
        sum += val;
        voicedBins++;
      }
    }

    if (voicedBins < 5) return 0;
    const average = sum / this.dataArray.length;
    return Math.min(average / 120, 1);
  }

  isSpeaking(threshold = 0.12) {
    return this.getVolumeLevel() > threshold;
  }

  getAudioContext() {
    return this.audioContext;
  }

  getOriginalStream() {
    return this.mediaStream;
  }

  stopCapture() {
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(track => track.stop());
      this.mediaStream = null;
    }
    this.analysisNodes.forEach(node => {
      try { node.disconnect(); } catch (e) {}
    });
    this.analysisNodes = [];
    if (this.sourceNode) {
      try { this.sourceNode.disconnect(); } catch (e) {}
      this.sourceNode = null;
    }
    if (this.analyser) {
      try { this.analyser.disconnect(); } catch (e) {}
      this.analyser = null;
    }
    this.dataArray = null;
    this.isCapturing = false;
  }

  async close() {
    this.stopCapture();
    if (this.audioContext) {
      await this.audioContext.close();
      this.audioContext = null;
    }
  }

  isActive() {
    return this.isCapturing;
  }
}

export class AudioPlayer {
  constructor() {
    this.audioContext = null;
    this.masterGain = null;
    this.duckingGain = null;
    this.compressor = null;
    this.reverbConvolver = null;
    this.reverbGain = null;
    this.dryGain = null;
    this.sources = new Map();
    this.peerVolumes = new Map();
    this.isDucking = false;
  }

  _buildReverbImpulse(duration = 1.2, decay = 2.5) {
    if (!this.audioContext) return null;
    const rate = this.audioContext.sampleRate;
    const length = Math.floor(rate * duration);
    const impulse = this.audioContext.createBuffer(2, length, rate);
    for (let channel = 0; channel < 2; channel++) {
      const data = impulse.getChannelData(channel);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
      }
    }
    return impulse;
  }

  async init() {
    this.audioContext = new (window.AudioContext || window.webkitAudioContext)({
      sampleRate: 48000,
      latencyHint: 'interactive'
    });
    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }

    this.compressor = this.audioContext.createDynamicsCompressor();
    this.compressor.threshold.value = -20;
    this.compressor.knee.value = 24;
    this.compressor.ratio.value = 8;
    this.compressor.attack.value = 0.004;
    this.compressor.release.value = 0.15;

    this.duckingGain = this.audioContext.createGain();
    this.duckingGain.gain.value = 1.0;

    this.masterGain = this.audioContext.createGain();
    this.masterGain.gain.value = 1.0;

    this.reverbConvolver = this.audioContext.createConvolver();
    this.reverbConvolver.buffer = this._buildReverbImpulse(0.9, 2.0);
    this.reverbGain = this.audioContext.createGain();
    this.reverbGain.gain.value = 0.18;
    this.dryGain = this.audioContext.createGain();
    this.dryGain.gain.value = 1.0;

    this.compressor.connect(this.duckingGain);
    this.duckingGain.connect(this.dryGain);
    this.duckingGain.connect(this.reverbConvolver);
    this.reverbConvolver.connect(this.reverbGain);
    this.dryGain.connect(this.masterGain);
    this.reverbGain.connect(this.masterGain);
    this.masterGain.connect(this.audioContext.destination);

    this.audioContext.listener.positionX.setValueAtTime(0, this.audioContext.currentTime);
    this.audioContext.listener.positionY.setValueAtTime(0, this.audioContext.currentTime);
    this.audioContext.listener.positionZ.setValueAtTime(0, this.audioContext.currentTime);
    if (typeof this.audioContext.listener.forwardX !== 'undefined') {
      this.audioContext.listener.forwardX.setValueAtTime(0, this.audioContext.currentTime);
      this.audioContext.listener.forwardY.setValueAtTime(0, this.audioContext.currentTime);
      this.audioContext.listener.forwardZ.setValueAtTime(-1, this.audioContext.currentTime);
      this.audioContext.listener.upX.setValueAtTime(0, this.audioContext.currentTime);
      this.audioContext.listener.upY.setValueAtTime(1, this.audioContext.currentTime);
      this.audioContext.listener.upZ.setValueAtTime(0, this.audioContext.currentTime);
    }
  }

  async playStream(peerId, stream) {
    if (!this.audioContext) {
      await this.init();
    }
    this.stopStream(peerId);

    const source = this.audioContext.createMediaStreamSource(stream);
    const highpass = this.audioContext.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 100;

    const peerGain = this.audioContext.createGain();
    peerGain.gain.value = 1.0;

    const panner = this.audioContext.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 1;
    panner.maxDistance = 50;
    panner.rolloffFactor = 1.2;
    panner.coneInnerAngle = 360;
    panner.coneOuterAngle = 0;
    panner.coneOuterGain = 0;
    panner.positionX.setValueAtTime(0, this.audioContext.currentTime);
    panner.positionY.setValueAtTime(0, this.audioContext.currentTime);
    panner.positionZ.setValueAtTime(-1, this.audioContext.currentTime);

    source.connect(highpass);
    highpass.connect(peerGain);
    peerGain.connect(panner);
    panner.connect(this.compressor);

    this.sources.set(peerId, { source, highpass, peerGain, panner });
    this.peerVolumes.set(peerId, 1.0);
  }

  setPeerPosition(peerId, x, y, z = -1) {
    const entry = this.sources.get(peerId);
    if (!entry || !entry.panner || !this.audioContext) return;
    const now = this.audioContext.currentTime;
    const ramp = 0.03;
    try {
      entry.panner.positionX.linearRampToValueAtTime(x, now + ramp);
      entry.panner.positionY.linearRampToValueAtTime(y, now + ramp);
      entry.panner.positionZ.linearRampToValueAtTime(z, now + ramp);
    } catch (e) {
      entry.panner.setPosition(x, y, z);
    }
  }

  setReverbLevel(value) {
    if (!this.reverbGain && this.audioContext) {
      const now = this.audioContext.currentTime;
      this.reverbGain.gain.cancelScheduledValues(now);
      this.reverbGain.gain.linearRampToValueAtTime(value, now + 0.1);
    }
  }

  setDucking(active, duckLevel = 0.15, fadeMs = 60) {
    if (!this.duckingGain || !this.audioContext) return;
    const targetGain = active ? duckLevel : 1.0;
    if (this.isDucking === active && Math.abs(this.duckingGain.gain.value - targetGain) < 0.01) {
      return;
    }
    this.isDucking = active;
    const now = this.audioContext.currentTime;
    const fade = fadeMs / 1000;
    this.duckingGain.gain.cancelScheduledValues(now);
    this.duckingGain.gain.setValueAtTime(this.duckingGain.gain.value, now);
    this.duckingGain.gain.linearRampToValueAtTime(targetGain, now + fade);
  }

  stopStream(peerId) {
    const entry = this.sources.get(peerId);
    if (entry) {
      try { entry.source.disconnect(); } catch (e) {}
      try { entry.highpass.disconnect(); } catch (e) {}
      try { entry.peerGain.disconnect(); } catch (e) {}
      try { entry.panner.disconnect(); } catch (e) {}
      this.sources.delete(peerId);
    }
    this.peerVolumes.delete(peerId);
  }

  stopAll() {
    for (const peerId of Array.from(this.sources.keys())) {
      this.stopStream(peerId);
    }
  }

  setVolume(peerId, value) {
    const entry = this.sources.get(peerId);
    if (entry) {
      entry.peerGain.gain.value = value;
    }
    this.peerVolumes.set(peerId, value);
  }

  setMasterVolume(value) {
    if (this.masterGain) {
      this.masterGain.gain.value = value;
    }
  }

  async close() {
    this.stopAll();
    if (this.compressor) { try { this.compressor.disconnect(); } catch (e) {} this.compressor = null; }
    if (this.dryGain) { try { this.dryGain.disconnect(); } catch (e) {} this.dryGain = null; }
    if (this.reverbConvolver) { try { this.reverbConvolver.disconnect(); } catch (e) {} this.reverbConvolver = null; }
    if (this.reverbGain) { try { this.reverbGain.disconnect(); } catch (e) {} this.reverbGain = null; }
    if (this.duckingGain) { try { this.duckingGain.disconnect(); } catch (e) {} this.duckingGain = null; }
    if (this.masterGain) { try { this.masterGain.disconnect(); } catch (e) {} this.masterGain = null; }
    if (this.audioContext) {
      await this.audioContext.close();
      this.audioContext = null;
    }
  }
}

export class VADController {
  constructor(audioProcessor, audioPlayer) {
    this.audioProcessor = audioProcessor;
    this.audioPlayer = audioPlayer;
    this.speakingThreshold = 0.1;
    this.silenceThreshold = 0.05;
    this.hangoverMs = 400;
    this.isUserSpeaking = false;
    this.lastSpeechTime = 0;
    this.listeners = new Map();
    this.intervalId = null;
  }

  on(event, cb) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(cb);
    return () => this.listeners.get(event).delete(cb);
  }

  emit(event, data) {
    this.listeners.get(event)?.forEach(cb => cb(data));
  }

  start(pollMs = 50) {
    if (this.intervalId) return;
    this.intervalId = setInterval(() => this._tick(), pollMs);
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isUserSpeaking = false;
    this.audioPlayer?.setDucking(false);
  }

  _tick() {
    if (!this.audioProcessor) return;
    const level = this.audioProcessor.getVolumeLevel();
    const now = Date.now();

    if (level >= this.speakingThreshold) {
      this.lastSpeechTime = now;
      if (!this.isUserSpeaking) {
        this.isUserSpeaking = true;
        this.audioPlayer?.setDucking(true, 0.12, 50);
        this.emit('speech-start', { level });
      }
    } else if (this.isUserSpeaking && level < this.silenceThreshold) {
      if (now - this.lastSpeechTime > this.hangoverMs) {
        this.isUserSpeaking = false;
        this.audioPlayer?.setDucking(false, 0.12, 120);
        this.emit('speech-end', { level });
      }
    }

    this.emit('volume', level);
  }

  isSpeaking() {
    return this.isUserSpeaking;
  }
}
