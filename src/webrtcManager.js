const DEFAULT_STUN_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun3.l.google.com:19302' },
  { urls: 'stun:stun4.l.google.com:19302' }
];

let cachedIceServers = null;
let cacheTimestamp = 0;
const CACHE_TTL = 10 * 60 * 1000;

async function probeStunLatency(server) {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve({ server, latency: Infinity }), 1500);
    const start = performance.now();
    try {
      const pc = new RTCPeerConnection({ iceServers: [server], iceCandidatePoolSize: 0 });
      pc.createDataChannel('probe');
      pc.createOffer()
        .then(offer => pc.setLocalDescription(offer))
        .catch(() => {});
      const done = () => {
        clearTimeout(timeout);
        try { pc.close(); } catch (e) {}
        resolve({ server, latency: performance.now() - start });
      };
      pc.onicecandidate = (e) => {
        if (e.candidate && (e.candidate.type === 'srflx' || e.candidate.type === 'prflx')) {
          done();
        }
      };
      setTimeout(done, 800);
    } catch (e) {
      clearTimeout(timeout);
      resolve({ server, latency: Infinity });
    }
  });
}

async function getOptimizedIceServers() {
  const now = Date.now();
  if (cachedIceServers && now - cacheTimestamp < CACHE_TTL) {
    return cachedIceServers;
  }
  try {
    const probes = DEFAULT_STUN_SERVERS.map(s => probeStunLatency(s));
    const results = await Promise.all(probes);
    const sorted = results
      .filter(r => r.latency < Infinity)
      .sort((a, b) => a.latency - b.latency)
      .map(r => r.server);
    const final = sorted.length > 0 ? sorted : DEFAULT_STUN_SERVERS;
    cachedIceServers = final;
    cacheTimestamp = now;
    return final;
  } catch (e) {
    return DEFAULT_STUN_SERVERS;
  }
}

const ICE_CONFIG_BASE = {
  iceCandidatePoolSize: 4,
  iceServers: DEFAULT_STUN_SERVERS
};

const MEDIA_CONSTRAINTS = {
  offerToReceiveAudio: true,
  offerToReceiveVideo: false
};

function prioritizeCandidate(candidate) {
  if (!candidate) return 0;
  const typeScore = { host: 100, srflx: 80, prflx: 60, relay: 40 };
  const protoScore = { udp: 10, tcp: 5 };
  const priority = candidate.priority || 0;
  return (typeScore[candidate.type] || 0) * 1000 + (protoScore[candidate.protocol] || 0) * 100 + Math.min(priority / 1000, 99);
}

export class WebRTCManager {
  constructor(signaling, localStream) {
    this.signaling = signaling;
    this.localStream = localStream;
    this.peerConnections = new Map();
    this.remoteStreams = new Map();
    this.dataChannels = new Map();
    this.pendingCandidates = new Map();
    this.listeners = new Map();
    this.iceServersPromise = getOptimizedIceServers();
  }

  on(event, callback) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event).add(callback);
    return () => this.listeners.get(event).delete(callback);
  }

  emit(event, data) {
    const callbacks = this.listeners.get(event);
    if (callbacks) {
      callbacks.forEach(cb => cb(data));
    }
  }

  async createPeerConnection(peerId, isInitiator) {
    if (this.peerConnections.has(peerId)) {
      return this.peerConnections.get(peerId);
    }

    const iceServers = await this.iceServersPromise;
    const iceConfig = { ...ICE_CONFIG_BASE, iceServers };
    const pc = new RTCPeerConnection(iceConfig);

    if (this.localStream) {
      this.localStream.getTracks().forEach(track => {
        pc.addTrack(track, this.localStream);
      });
    }

    if (isInitiator) {
      try {
        const dataChannel = pc.createDataChannel('voice-data', {
          ordered: false,
          maxRetransmits: 0
        });
        this.setupDataChannel(dataChannel, peerId);
      } catch (e) {
        console.warn('DataChannel creation failed:', e);
      }
    }

    pc.ontrack = (event) => {
      const [stream] = event.streams;
      this.remoteStreams.set(peerId, stream);
      this.emit('remote-stream', { peerId, stream });
    };

    pc.ondatachannel = (event) => {
      this.setupDataChannel(event.channel, peerId);
    };

    const candidateQueue = [];
    let flushTimer = null;
    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      const score = prioritizeCandidate(event.candidate);
      candidateQueue.push({ candidate: event.candidate, score });
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = setTimeout(() => {
        candidateQueue
          .sort((a, b) => b.score - a.score)
          .forEach(({ candidate }) => {
            this.signaling.sendIceCandidate(peerId, candidate);
          });
        candidateQueue.length = 0;
      }, 40);
    };

    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') {
        candidateQueue
          .sort((a, b) => b.score - a.score)
          .forEach(({ candidate }) => {
            this.signaling.sendIceCandidate(peerId, candidate);
          });
        candidateQueue.length = 0;
      }
    };

    pc.oniceconnectionstatechange = () => {
      const state = pc.iceConnectionState;
      this.emit('connection-state', { peerId, state });
      if (state === 'failed') {
        try { pc.restartIce(); } catch (e) {}
      }
      if (state === 'failed' || state === 'disconnected' || state === 'closed') {
        setTimeout(() => {
          if (pc.iceConnectionState === state) {
            this.removePeer(peerId);
          }
        }, 4000);
      }
    };

    pc.onconnectionstatechange = () => {
      this.emit('peer-connection-state', { peerId, state: pc.connectionState });
    };

    this.peerConnections.set(peerId, pc);
    this.emit('peer-added', { peerId });

    const pending = this.pendingCandidates.get(peerId) || [];
    pending.forEach(c => pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {}));
    this.pendingCandidates.delete(peerId);

    return pc;
  }

  setupDataChannel(dataChannel, peerId) {
    dataChannel.onopen = () => {
      this.dataChannels.set(peerId, dataChannel);
      this.emit('data-channel-open', { peerId });
    };

    dataChannel.onmessage = (event) => {
      this.emit('data-message', { peerId, data: event.data });
    };

    dataChannel.onclose = () => {
      this.dataChannels.delete(peerId);
      this.emit('data-channel-close', { peerId });
    };

    dataChannel.onerror = (error) => {
      this.emit('data-channel-error', { peerId, error });
    };
  }

  async createOffer(peerId) {
    const pc = await this.createPeerConnection(peerId, true);
    try {
      const offer = await pc.createOffer(MEDIA_CONSTRAINTS);
      await pc.setLocalDescription(offer);
      const sendSdp = () => {
        if (pc.iceGatheringState === 'complete' || (pc.localDescription && pc.localDescription.sdp.includes('a=candidate'))) {
          this.signaling.sendOffer(peerId, pc.localDescription);
        } else {
          setTimeout(sendSdp, 50);
        }
      };
      sendSdp();
    } catch (error) {
      console.error('Error creating offer:', error);
      this.emit('error', { peerId, error });
    }
  }

  async handleOffer(peerId, offer) {
    const pc = await this.createPeerConnection(peerId, false);
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      const answer = await pc.createAnswer(MEDIA_CONSTRAINTS);
      await pc.setLocalDescription(answer);
      const sendSdp = () => {
        if (pc.iceGatheringState === 'complete' || (pc.localDescription && pc.localDescription.sdp.includes('a=candidate'))) {
          this.signaling.sendAnswer(peerId, pc.localDescription);
        } else {
          setTimeout(sendSdp, 50);
        }
      };
      sendSdp();
    } catch (error) {
      console.error('Error handling offer:', error);
      this.emit('error', { peerId, error });
    }
  }

  async handleAnswer(peerId, answer) {
    const pc = this.peerConnections.get(peerId);
    if (pc) {
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(answer));
      } catch (error) {
        console.error('Error handling answer:', error);
        this.emit('error', { peerId, error });
      }
    }
  }

  async handleIceCandidate(peerId, candidate) {
    const pc = this.peerConnections.get(peerId);
    if (pc) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (error) {
        if (!this.pendingCandidates.has(peerId)) {
          this.pendingCandidates.set(peerId, []);
        }
        this.pendingCandidates.get(peerId).push(candidate);
      }
    } else {
      if (!this.pendingCandidates.has(peerId)) {
        this.pendingCandidates.set(peerId, []);
      }
      this.pendingCandidates.get(peerId).push(candidate);
    }
  }

  removePeer(peerId) {
    const pc = this.peerConnections.get(peerId);
    if (pc) {
      try { pc.close(); } catch (e) {}
      this.peerConnections.delete(peerId);
    }
    this.remoteStreams.delete(peerId);
    this.dataChannels.delete(peerId);
    this.pendingCandidates.delete(peerId);
    this.emit('peer-removed', { peerId });
  }

  setLocalStream(stream) {
    this.localStream = stream;
    this.peerConnections.forEach((pc) => {
      const senders = pc.getSenders();
      senders.forEach(sender => {
        if (sender.track && sender.track.kind === 'audio') {
          stream.getAudioTracks().forEach(track => {
            try { sender.replaceTrack(track); } catch (e) {}
          });
        }
      });
    });
  }

  setMuted(muted) {
    if (this.localStream) {
      this.localStream.getAudioTracks().forEach(track => {
        track.enabled = !muted;
      });
    }
  }

  sendData(peerId, data) {
    const dc = this.dataChannels.get(peerId);
    if (dc && dc.readyState === 'open') {
      dc.send(data);
    }
  }

  broadcastData(data) {
    this.dataChannels.forEach((dc) => {
      if (dc.readyState === 'open') {
        dc.send(data);
      }
    });
  }

  getPeers() {
    return Array.from(this.peerConnections.keys());
  }

  getRemoteStream(peerId) {
    return this.remoteStreams.get(peerId);
  }

  getConnectionState(peerId) {
    const pc = this.peerConnections.get(peerId);
    return pc ? pc.iceConnectionState : 'unknown';
  }

  closeAll() {
    this.peerConnections.forEach((pc) => {
      try { pc.close(); } catch (e) {}
    });
    this.peerConnections.clear();
    this.remoteStreams.clear();
    this.dataChannels.clear();
    this.pendingCandidates.clear();
  }
}
