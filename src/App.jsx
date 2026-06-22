import React, { useState, useEffect, useRef, useCallback } from 'react';
import { SignalingClient } from './signaling.js';
import { AudioProcessor, AudioPlayer, VADController } from './audioProcessor.js';
import { WebRTCManager } from './webrtcManager.js';

const SIGNALING_URL = 'ws://localhost:3001';

function Lobby({ onCreateRoom, onJoinRoom, error, loading }) {
  const [roomId, setRoomId] = useState('');

  const handleJoin = () => {
    if (roomId.trim()) {
      onJoinRoom(roomId.trim().toUpperCase());
    }
  };

  return (
    <div className="lobby">
      <div className="header">
        <h1>🎙️ CS 语音对讲</h1>
        <p>WebRTC · 3D 空间音效 · AEC + VAD</p>
      </div>

      {error && <div className="error-message">{error}</div>}

      <button
        className="btn btn-primary"
        onClick={onCreateRoom}
        disabled={loading}
      >
        {loading ? <span className="spinner"></span> : null}
        创建房间
      </button>

      <div className="divider">
        <span>或</span>
      </div>

      <div className="input-group">
        <label>输入房间 ID</label>
        <input
          type="text"
          placeholder="例如: AB12CD"
          value={roomId}
          onChange={(e) => setRoomId(e.target.value.toUpperCase())}
          maxLength={6}
          onKeyDown={(e) => e.key === 'Enter' && handleJoin()}
          disabled={loading}
        />
      </div>

      <button
        className="btn btn-secondary"
        onClick={handleJoin}
        disabled={!roomId.trim() || loading}
      >
        加入房间
      </button>
    </div>
  );
}

function SpatialAvatar({
  peerId,
  label,
  isSelf,
  position,
  onPositionChange,
  isSpeaking,
  connectionState,
  audioPlayerRef
}) {
  const [dragging, setDragging] = useState(false);
  const containerRef = useRef(null);
  const dragOffset = useRef({ x: 0, y: 0 });

  const getShortId = (id) => id ? id.substring(0, 4).toUpperCase() : '????';

  const screenToAudioCoords = (clientX, clientY) => {
    const el = containerRef.current?.parentElement;
    if (!el) return { x: 0, y: 0, z: -1 };
    const rect = el.getBoundingClientRect();
    const cx = (clientX - rect.left) / rect.width;
    const cy = (clientY - rect.top) / rect.height;
    const ax = (cx - 0.5) * 6;
    const ay = (0.5 - cy) * 4;
    return { x: ax, y: ay, z: -1 };
  };

  const applyPannerPosition = (x, y, z) => {
    if (isSelf || !audioPlayerRef?.current) return;
    audioPlayerRef.current.setPeerPosition(peerId, x, y, z);
  };

  useEffect(() => {
    applyPannerPosition(position.x, position.y, position.z);
  }, [position.x, position.y, position.z, peerId, isSelf, audioPlayerRef]);

  const handlePointerDown = (e) => {
    if (isSelf) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    dragOffset.current = {
      x: e.clientX - (rect.left + rect.width / 2),
      y: e.clientY - (rect.top + rect.height / 2)
    };
    setDragging(true);
  };

  const handlePointerMove = (e) => {
    if (!dragging || isSelf) return;
    const coords = screenToAudioCoords(e.clientX - dragOffset.current.x, e.clientY - dragOffset.current.y);
    const newPos = {
      x: Math.max(-3, Math.min(3, coords.x)),
      y: Math.max(-2, Math.min(2, coords.y)),
      z: -1
    };
    onPositionChange(peerId, newPos);
  };

  const handlePointerUp = (e) => {
    if (!dragging) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    setDragging(false);
  };

  const leftPct = ((position.x / 6) + 0.5) * 100;
  const topPct = (0.5 - (position.y / 4)) * 100;

  const getStateText = () => {
    if (isSelf) return isSpeaking ? '说话中' : '你（不可拖拽）';
    const map = {
      'new': '连接中', 'checking': '检查中', 'connected': '已连接',
      'completed': '已连接', 'failed': '失败', 'disconnected': '已断开',
      'closed': '已关闭'
    };
    return `${map[connectionState] || connectionState}${isSpeaking ? ' · 说话中' : ''}`;
  };

  return (
    <div
      ref={containerRef}
      className={`spatial-avatar ${dragging ? 'dragging' : ''} ${isSelf ? 'self' : ''}`}
      style={{ left: `${leftPct}%`, top: `${topPct}%` }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <div className={`avatar-circle ${isSpeaking ? 'speaking' : ''} ${isSelf ? 'self-circle' : ''}`}>
        {getShortId(label || peerId)}
      </div>
      <div className="avatar-label">
        {isSelf ? `你(${getShortId(peerId)})` : getShortId(peerId)}
      </div>
      <div className="avatar-state">{getStateText()}</div>
    </div>
  );
}

function SpatialCanvas({
  myClientId,
  peers,
  peerPositions,
  onPeerPositionChange,
  selfSpeaking,
  connectionStates,
  audioPlayerRef
}) {
  const allPositions = {
    ...peerPositions,
    [myClientId]: peerPositions[myClientId] || { x: 0, y: 0, z: 0 }
  };

  const allPeers = [myClientId, ...peers];

  return (
    <div className="spatial-canvas">
      <div className="spatial-canvas-hint">
        💡 拖拽成员头像调整 3D 声音位置
      </div>
      <div className="spatial-grid">
        <div className="grid-line grid-vert" style={{ left: '50%' }}></div>
        <div className="grid-line grid-horiz" style={{ top: '50%' }}></div>
        <div className="grid-center">🎧</div>
      </div>
      {allPeers.map((peerId) => (
        <SpatialAvatar
          key={peerId}
          peerId={peerId}
          label={peerId}
          isSelf={peerId === myClientId}
          position={allPositions[peerId] || { x: (Math.random() - 0.5) * 4, y: (Math.random() - 0.5) * 2, z: -1 }}
          onPositionChange={onPeerPositionChange}
          isSpeaking={peerId === myClientId ? selfSpeaking : false}
          connectionState={connectionStates[peerId] || 'new'}
          audioPlayerRef={audioPlayerRef}
        />
      ))}
    </div>
  );
}

function RoomView({
  roomId,
  peers,
  myClientId,
  muted,
  selfSpeaking,
  onToggleMute,
  onLeave,
  volumeLevel,
  connectionStates,
  peerPositions,
  onPeerPositionChange,
  audioPlayerRef
}) {
  const [copied, setCopied] = useState(false);

  const copyRoomId = async () => {
    try {
      await navigator.clipboard.writeText(roomId);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      console.error('Copy failed:', e);
    }
  };

  return (
    <div className="room room-spatial">
      <div className="room-header">
        <div className="room-id-label">房间 ID</div>
        <div className="room-id">{roomId}</div>
        <button className="copy-btn" onClick={copyRoomId}>
          {copied ? '✓ 已复制' : '📋 复制 ID'}
        </button>
      </div>

      <div className="status-bar">
        <span className={`status-dot ${muted ? 'muted' : ''}`}></span>
        <span>
          {muted ? '麦克风已静音' : selfSpeaking ? '🎤 正在说话（自动压低对方音量）' : '麦克风已开启'}
        </span>
      </div>
      <div className="volume-meter">
        <div
          className="volume-meter-fill"
          style={{ width: `${Math.min(volumeLevel * 150, 100)}%` }}
        ></div>
      </div>

      <SpatialCanvas
        myClientId={myClientId}
        peers={peers}
        peerPositions={peerPositions}
        onPeerPositionChange={onPeerPositionChange}
        selfSpeaking={selfSpeaking && !muted}
        connectionStates={connectionStates}
        audioPlayerRef={audioPlayerRef}
      />

      <div className="controls">
        <button
          className={`btn ${muted ? 'btn-primary' : 'btn-muted'}`}
          onClick={onToggleMute}
        >
          {muted ? '🔊 取消静音' : '🎤 静音'}
        </button>
        <button className="btn btn-danger" onClick={onLeave}>
          🚪 离开房间
        </button>
      </div>
    </div>
  );
}

export default function App() {
  const [state, setState] = useState('lobby');
  const [roomId, setRoomId] = useState(null);
  const [myClientId, setMyClientId] = useState(null);
  const [peers, setPeers] = useState([]);
  const [muted, setMuted] = useState(false);
  const [selfSpeaking, setSelfSpeaking] = useState(false);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [volumeLevel, setVolumeLevel] = useState(0);
  const [connectionStates, setConnectionStates] = useState({});
  const [peerPositions, setPeerPositions] = useState({});

  const signalingRef = useRef(null);
  const audioProcessorRef = useRef(null);
  const audioPlayerRef = useRef(null);
  const webrtcRef = useRef(null);
  const vadRef = useRef(null);

  const mutedRef = useRef(muted);
  useEffect(() => { mutedRef.current = muted; }, [muted]);

  const cleanup = useCallback(() => {
    if (vadRef.current) { vadRef.current.stop(); vadRef.current = null; }
    if (webrtcRef.current) { webrtcRef.current.closeAll(); webrtcRef.current = null; }
    if (audioProcessorRef.current) { audioProcessorRef.current.close(); audioProcessorRef.current = null; }
    if (audioPlayerRef.current) { audioPlayerRef.current.close(); audioPlayerRef.current = null; }
    if (signalingRef.current) { signalingRef.current.leaveRoom(); signalingRef.current.disconnect(); signalingRef.current = null; }
  }, []);

  useEffect(() => () => cleanup(), [cleanup]);

  const randomPeerPosition = () => ({
    x: (Math.random() - 0.5) * 5,
    y: (Math.random() - 0.5) * 3,
    z: -1 - Math.random() * 2
  });

  const handlePeerPositionChange = useCallback((peerId, pos) => {
    setPeerPositions(prev => ({ ...prev, [peerId]: pos }));
  }, []);

  const setupWebRTC = useCallback((signaling, localStream) => {
    const webrtc = new WebRTCManager(signaling, localStream);
    webrtcRef.current = webrtc;

    webrtc.on('remote-stream', ({ peerId, stream }) => {
      if (audioPlayerRef.current) {
        audioPlayerRef.current.playStream(peerId, stream);
        setPeerPositions(prev => {
          if (prev[peerId]) return prev;
          const pos = randomPeerPosition();
          return { ...prev, [peerId]: pos };
        });
      }
    });

    webrtc.on('peer-removed', ({ peerId }) => {
      if (audioPlayerRef.current) {
        audioPlayerRef.current.stopStream(peerId);
      }
      setPeers(prev => prev.filter(p => p !== peerId));
      setConnectionStates(prev => {
        const next = { ...prev };
        delete next[peerId];
        return next;
      });
      setPeerPositions(prev => {
        const next = { ...prev };
        delete next[peerId];
        return next;
      });
    });

    webrtc.on('connection-state', ({ peerId, state }) => {
      setConnectionStates(prev => ({ ...prev, [peerId]: state }));
    });

    webrtc.on('peer-added', ({ peerId }) => {
      setConnectionStates(prev => ({ ...prev, [peerId]: 'new' }));
    });

    signaling.on('offer', ({ from, offer }) => webrtc.handleOffer(from, offer));
    signaling.on('answer', ({ from, answer }) => webrtc.handleAnswer(from, answer));
    signaling.on('ice-candidate', ({ from, candidate }) => webrtc.handleIceCandidate(from, candidate));

    signaling.on('peer-joined', ({ peerId }) => {
      setPeers(prev => [...prev, peerId]);
      webrtc.createOffer(peerId);
    });

    signaling.on('peer-left', ({ peerId }) => webrtc.removePeer(peerId));

    return webrtc;
  }, []);

  const initAudioAndStartVAD = useCallback(async () => {
    const audioProcessor = new AudioProcessor();
    audioProcessorRef.current = audioProcessor;
    const originalStream = await audioProcessor.startCapture();

    const audioPlayer = new AudioPlayer();
    await audioPlayer.init();
    audioPlayerRef.current = audioPlayer;

    const vad = new VADController(audioProcessor, audioPlayer);
    vadRef.current = vad;

    vad.on('volume', (level) => setVolumeLevel(mutedRef.current ? 0 : level));
    vad.on('speech-start', () => { if (!mutedRef.current) setSelfSpeaking(true); });
    vad.on('speech-end', () => setSelfSpeaking(false));
    vad.start(50);

    return originalStream;
  }, []);

  const handleCreateRoom = useCallback(async () => {
    setError(null);
    setLoading(true);
    setPeerPositions({});
    try {
      const localStream = await initAudioAndStartVAD();
      const signaling = new SignalingClient(SIGNALING_URL);
      signalingRef.current = signaling;
      signaling.on('error', ({ message }) => setError(message));
      signaling.on('room-created', ({ roomId, clientId }) => {
        setRoomId(roomId);
        setMyClientId(clientId);
        setPeers([]);
        setPeerPositions(prev => ({ ...prev, [clientId]: { x: 0, y: 0, z: 0 } }));
        setState('room');
        setupWebRTC(signaling, localStream);
      });
      await signaling.connect();
      signaling.createRoom();
    } catch (err) {
      console.error('Create room error:', err);
      setError(err.message || '创建房间失败，请检查麦克风权限');
      cleanup();
    } finally {
      setLoading(false);
    }
  }, [initAudioAndStartVAD, setupWebRTC, cleanup]);

  const handleJoinRoom = useCallback(async (roomIdToJoin) => {
    setError(null);
    setLoading(true);
    setPeerPositions({});
    try {
      const localStream = await initAudioAndStartVAD();
      const signaling = new SignalingClient(SIGNALING_URL);
      signalingRef.current = signaling;
      signaling.on('error', ({ message }) => {
        setError(message);
        setLoading(false);
        cleanup();
        setState('lobby');
      });
      signaling.on('joined-room', ({ roomId, clientId, peers: existingPeers }) => {
        setRoomId(roomId);
        setMyClientId(clientId);
        setPeers(existingPeers);
        setPeerPositions(prev => ({ ...prev, [clientId]: { x: 0, y: 0, z: 0 } }));
        setState('room');
        const webrtc = setupWebRTC(signaling, localStream);
        existingPeers.forEach(peerId => webrtc.createOffer(peerId));
      });
      await signaling.connect();
      signaling.joinRoom(roomIdToJoin);
    } catch (err) {
      console.error('Join room error:', err);
      setError(err.message || '加入房间失败，请检查麦克风权限');
      cleanup();
      setLoading(false);
    }
  }, [initAudioAndStartVAD, setupWebRTC, cleanup]);

  const handleToggleMute = useCallback(() => {
    const newMuted = !muted;
    setMuted(newMuted);
    if (webrtcRef.current) webrtcRef.current.setMuted(newMuted);
    if (newMuted) {
      setSelfSpeaking(false);
      setVolumeLevel(0);
      audioPlayerRef.current?.setDucking(false);
    }
  }, [muted]);

  const handleLeave = useCallback(() => {
    cleanup();
    setRoomId(null);
    setMyClientId(null);
    setPeers([]);
    setMuted(false);
    setSelfSpeaking(false);
    setVolumeLevel(0);
    setConnectionStates({});
    setPeerPositions({});
    setError(null);
    setState('lobby');
  }, [cleanup]);

  return (
    <div className="app">
      <div className="container container-spatial">
        {state === 'lobby' && (
          <Lobby
            onCreateRoom={handleCreateRoom}
            onJoinRoom={handleJoinRoom}
            error={error}
            loading={loading}
          />
        )}
        {state === 'room' && (
          <RoomView
            roomId={roomId}
            peers={peers}
            myClientId={myClientId}
            muted={muted}
            selfSpeaking={selfSpeaking}
            onToggleMute={handleToggleMute}
            onLeave={handleLeave}
            volumeLevel={volumeLevel}
            connectionStates={connectionStates}
            peerPositions={peerPositions}
            onPeerPositionChange={handlePeerPositionChange}
            audioPlayerRef={audioPlayerRef}
          />
        )}
        {loading && state === 'lobby' && (
          <div className="loading">
            <span className="spinner"></span>
            正在连接...
          </div>
        )}
      </div>
    </div>
  );
}
