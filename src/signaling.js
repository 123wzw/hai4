export class SignalingClient {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.clientId = null;
    this.listeners = new Map();
    this.connected = false;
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

  connect() {
    return new Promise((resolve, reject) => {
      try {
        this.ws = new WebSocket(this.url);
      } catch (e) {
        reject(e);
        return;
      }

      this.ws.onopen = () => {
        this.connected = true;
        this.emit('connected');
        resolve();
      };

      this.ws.onerror = (err) => {
        reject(err);
      };

      this.ws.onclose = () => {
        this.connected = false;
        this.emit('disconnected');
      };

      this.ws.onmessage = (event) => {
        const message = JSON.parse(event.data);
        this.handleMessage(message);
      };
    });
  }

  handleMessage(message) {
    switch (message.type) {
      case 'room-created':
        this.clientId = message.clientId;
        this.emit('room-created', { roomId: message.roomId, clientId: message.clientId });
        break;
      case 'joined-room':
        this.clientId = message.clientId;
        this.emit('joined-room', {
          roomId: message.roomId,
          clientId: message.clientId,
          peers: message.peers
        });
        break;
      case 'peer-joined':
        this.emit('peer-joined', { peerId: message.peerId });
        break;
      case 'peer-left':
        this.emit('peer-left', { peerId: message.peerId });
        break;
      case 'offer':
        this.emit('offer', { from: message.from, offer: message.offer });
        break;
      case 'answer':
        this.emit('answer', { from: message.from, answer: message.answer });
        break;
      case 'ice-candidate':
        this.emit('ice-candidate', {
          from: message.from,
          candidate: message.candidate
        });
        break;
      case 'error':
        this.emit('error', { error: message.error, message: message.message });
        break;
    }
  }

  send(message) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  createRoom() {
    this.send({ type: 'create-room' });
  }

  joinRoom(roomId) {
    this.send({ type: 'join-room', roomId });
  }

  leaveRoom() {
    this.send({ type: 'leave-room' });
  }

  sendOffer(to, offer) {
    this.send({ type: 'offer', to, offer });
  }

  sendAnswer(to, answer) {
    this.send({ type: 'answer', to, answer });
  }

  sendIceCandidate(to, candidate) {
    this.send({ type: 'ice-candidate', to, candidate });
  }

  disconnect() {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
