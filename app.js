const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { Chess } = require('chess.js');
const axios = require('axios');

const PORT = process.env.PORT || 3000;
const RENDER_EXTERNAL_URL = process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`;

// URL Raw của GitHub Gist chứa giao diện HTML của bạn
const GIST_HTML_URL = 'https://gist.githubusercontent.com/opfkdr-gif/493574c699b41d7f35d5ce1da158a7db/raw/944f0726e7c1d485ac41be8f3056d8e17a7d6692/gistfile1.txt';

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*", methods: ["GET", "POST"] }
});

app.use(express.json());

// =========================================================
// FIREBASE REALTIME DATABASE
// =========================================================
const { initializeApp } = require('firebase/app');
const { getDatabase, ref, set, get } = require('firebase/database');

const firebaseConfig = {
  apiKey: "AIzaSyAmjfbfJRojRb-J_46Zejjx_b1xhGCu7Dc",
  authDomain: "shop-306b5.firebaseapp.com",
  databaseURL: "https://shop-306b5-default-rtdb.firebaseio.com",
  projectId: "shop-306b5",
  storageBucket: "shop-306b5.firebasestorage.app",
  messagingSenderId: "746111334458",
  appId: "1:746111334458:web:660bf049186ec8ed56dd03"
};

const firebaseApp = initializeApp(firebaseConfig);
const db = getDatabase(firebaseApp);

async function uploadRankToFirebase() {
  try {
    const season = getCurrentSeason();
    const rankList = getRankList(); // đã có sort + rank

    const firebasePlayers = {};
    for (const [emailKey, playerData] of Object.entries(players)) {
      const key = formatEmailForFirebaseKey(emailKey || (playerData && playerData.email));
      if (!key) continue;
      firebasePlayers[key] = playerData;
    }

    const payload = {
      currentSeason: season,
      lastUpdated: Date.now(),
      players: firebasePlayers,
      rankList: rankList          // mảng đã xếp hạng
    };

    await set(ref(db, 'chess_ranks'), payload);
    console.log(`[Firebase] Rank uploaded successfully (season ${season}, ${rankList.length} players)`);
  } catch (err) {
    console.error('[Firebase] Upload error:', err.message);
  }
}

// =========================================================
// RANK / TOURNAMENT SYSTEM (đặt sau app.use(express.json()))
// =========================================================
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const PLAYERS_FILE = path.join(DATA_DIR, 'players.json');

if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Mùa giải: bắt đầu 1796058000, mỗi mùa 2 tháng (~60 ngày)
const SEASON_START = 1796058000;
const SEASON_DURATION = 60 * 24 * 60 * 60;

function getCurrentSeason() {
    const now = Math.floor(Date.now() / 1000);
    if (now < SEASON_START) return 1;
    return Math.floor((now - SEASON_START) / SEASON_DURATION) + 1;
}

function loadPlayers() {
    try {
        if (fs.existsSync(PLAYERS_FILE)) {
            return JSON.parse(fs.readFileSync(PLAYERS_FILE, 'utf8'));
        }
    } catch (e) {
        console.error('[Players] Load error:', e.message);
    }
    return {};
}

function savePlayers() {
    try {
        const tmp = PLAYERS_FILE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(players, null, 2));
        fs.renameSync(tmp, PLAYERS_FILE);
    } catch (e) {
        console.error('[Players] Save error:', e.message);
    }
}

let players = loadPlayers(); // { email: { email, points, season, wins, losses, registeredAt } }
let lastSeason = null;

// Lấy season đã lưu (nếu có)
try {
    const metaPath = path.join(DATA_DIR, 'meta.json');
    if (fs.existsSync(metaPath)) {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        lastSeason = meta.lastSeason || null;
    }
} catch (e) {}

function saveMeta(season) {
    try {
        const metaPath = path.join(DATA_DIR, 'meta.json');
        fs.writeFileSync(metaPath, JSON.stringify({ lastSeason: season }, null, 2));
    } catch (e) {
        console.error('[Meta] Save error:', e.message);
    }
}

// Reset ALL người chơi về 0 khi sang mùa mới
function resetAllIfNewSeason() {
    const current = getCurrentSeason();

    // Lần đầu chạy server
    if (lastSeason === null) {
        lastSeason = current;
        saveMeta(current);
        // Đồng bộ season cho mọi player hiện có
        Object.values(players).forEach((p) => {
            p.season = current;
        });
        savePlayers();
        return;
    }

    // Sang mùa mới → reset hết
    // Sang mùa mới → reset hết
    if (current !== lastSeason) {
        console.log(`[Season] New season ${current} (old: ${lastSeason}) → reset ALL players to 0`);

        Object.values(players).forEach((p) => {
            p.season = current;
            p.points = 0;
            p.wins = 0;
            p.losses = 0;
        });

        lastSeason = current;
        saveMeta(current);
        savePlayers();

        // Báo rank socket
        if (typeof rankIo !== 'undefined') {
            rankIo.emit('rank_updated', {
                season: current,
                players: getRankList()
            });
        }

        // === THÊM DÒNG NÀY ===
        uploadRankToFirebase();
    }
}


// Giữ ensureSeason cho an toàn (phòng player cũ)
function ensureSeason(player) {
    const current = getCurrentSeason();
    if (player.season !== current) {
        player.season = current;
        player.points = 0;
        player.wins = 0;
        player.losses = 0;
    }
    return player;
}

function getRankList() {
    resetAllIfNewSeason();
    const season = getCurrentSeason();
    return Object.values(players)
        .map((p) => {
            ensureSeason(p);
            return {
                email: p.email,
                points: p.points,
                wins: p.wins || 0,
                losses: p.losses || 0,
                season: p.season
            };
        })
        .filter((p) => p.season === season)
        .sort((a, b) => b.points - a.points)
        .map((p, index) => ({ rank: index + 1, ...p }));
}

// Cộng/trừ điểm (thắng +50, thua -50, không âm)
function applyMatchResult(winnerEmail, loserEmail) {
    resetAllIfNewSeason();
    let changed = false;

    if (winnerEmail && players[winnerEmail]) {
        ensureSeason(players[winnerEmail]);
        players[winnerEmail].points += 50;
        players[winnerEmail].wins = (players[winnerEmail].wins || 0) + 1;
        changed = true;
    }

    if (loserEmail && players[loserEmail]) {
        ensureSeason(players[loserEmail]);
        players[loserEmail].points = Math.max(0, players[loserEmail].points - 50);
        players[loserEmail].losses = (players[loserEmail].losses || 0) + 1;
        changed = true;
    }

    if (changed) {
        savePlayers();
        if (typeof rankIo !== 'undefined') {
            rankIo.emit('rank_updated', {
                season: getCurrentSeason(),
                players: getRankList()
            });
        }
        // === THÊM DÒNG NÀY ===
        uploadRankToFirebase();
    }
}

// ---------- API ----------
app.post('/registertournament', (req, res) => {
    const emailRaw = (req.body && req.body.email) || '';
    const email = String(emailRaw).trim().toLowerCase();

    if (!email || !email.includes('@')) {
        return res.status(400).json({ ok: false, message: 'Email không hợp lệ' });
    }

    if (players[email]) {
        ensureSeason(players[email]);
        savePlayers();
        return res.json({
            ok: true,
            message: 'Email đã đăng ký trước đó',
            player: players[email]
        });
    }

    players[email] = {
        email,
        points: 0,
        season: getCurrentSeason(),
        wins: 0,
        losses: 0,
        registeredAt: Date.now()
    };
    savePlayers();

    rankIo.emit('rank_updated', {
        season: getCurrentSeason(),
        players: getRankList()
    });
    uploadRankToFirebase();

    res.json({
        ok: true,
        message: 'Đăng ký thành công',
        player: players[email]
    });
});

app.get('/ranklist', (req, res) => {
    resetAllIfNewSeason();
    Object.values(players).forEach(ensureSeason);
    savePlayers();
    res.json({
        season: getCurrentSeason(),
        players: getRankList()
    });
});

// ---------- Socket riêng cho rank (namespace /rank) ----------
const rankIo = io.of('/rank');

rankIo.on('connection', (socket) => {
    console.log('[Rank Socket] Connected:', socket.id);

    socket.on('get_ranklist', () => {
        resetAllIfNewSeason();
        Object.values(players).forEach(ensureSeason);
        socket.emit('ranklist', {
            season: getCurrentSeason(),
            players: getRankList()
        });
    });

    socket.on('disconnect', () => {
        console.log('[Rank Socket] Disconnected:', socket.id);
    });
});

console.log('[Tournament] Rank system ready. Season:', getCurrentSeason());

// ==========================================
// 0. TRANG DEFAULT: TẢI HTML TRỰC TIẾP TỪ GIST
// ==========================================
app.get('/', async (req, res) => {
    try {
        const response = await axios.get(GIST_HTML_URL);
        res.setHeader('Content-Type', 'text/html');
        res.status(200).send(response.data);
    } catch (err) {
        console.error('[Gist Loader Error]:', err.message);
        res.status(500).send(`
            <h2>Không thể tải giao diện từ GitHub Gist!</h2>
            <p>Lỗi: ${err.message}</p>
        `);
    }
});

// ==========================================
// 1. AUTO PING ĐỂ CHỐNG SLEEP TRÊN RENDER
// ==========================================
app.get('/ping', (req, res) => {
    res.status(200).send('OK - Server Active');
});

setInterval(async () => {
    try {
        await axios.get(`${RENDER_EXTERNAL_URL}/ping`);
        console.log(`[Self-Ping] Successfully pinged: ${RENDER_EXTERNAL_URL}/ping`);
    } catch (err) {
        console.error('[Self-Ping] Error:', err.message);
    }
}, 10 * 60 * 1000); // Mỗi 10 phút

// ==========================================
// 2. MATCHMAKING & SOCKET.IO REALTIME
// ==========================================
let waitingCasualPlayer = null;
let waitingTournamentPlayer = null;
const rooms = new Map();

function resolveMatchMode(data = {}, email = null) {
    const rawMode = String((data && data.mode) || '').trim().toLowerCase();
    if (rawMode === 'tournament' || rawMode === 'ranked') {
        return email ? 'tournament' : 'casual';
    }
    if (rawMode === 'casual' || rawMode === 'normal') {
        return 'casual';
    }
    // Nếu client không gửi mode: có email đã đăng ký giải đấu thì vào giải, còn lại vào đấu thường
    return (email && typeof players !== 'undefined' && players[email]) ? 'tournament' : 'casual';
}

function removeFromQueues(socketId) {
    if (waitingCasualPlayer && waitingCasualPlayer.id === socketId) {
        waitingCasualPlayer = null;
    }
    if (waitingTournamentPlayer && waitingTournamentPlayer.id === socketId) {
        waitingTournamentPlayer = null;
    }
}

function startMatchRoom(player1, player2, mode) {
    const roomId = `${mode}_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const newGame = new Chess();

    rooms.set(roomId, {
        mode, // 'casual' | 'tournament'
        game: newGame,
        players: {
            white: player1.id,
            black: player2.id
        },
        emails: {
            white: mode === 'tournament' ? (player1.data.email || null) : null,
            black: mode === 'tournament' ? (player2.data.email || null) : null
        }
    });

    player1.join(roomId);
    player2.join(roomId);

    io.to(player1.id).emit('match_found', {
        roomId,
        color: 'white',
        fen: newGame.fen(),
        mode
    });
    io.to(player2.id).emit('match_found', {
        roomId,
        color: 'black',
        fen: newGame.fen(),
        mode
    });
}

io.on('connection', (socket) => {
    console.log(`[Socket] Connected: ${socket.id}`);

    socket.on('find_match', (data = {}) => {
        const email = (data && data.email ? String(data.email) : '').trim().toLowerCase() || null;
        const mode = resolveMatchMode(data, email);

        socket.data.email = email;
        socket.data.mode = mode;

        removeFromQueues(socket.id);

        if (mode === 'tournament') {
            if (!email || !players[email]) {
                socket.emit('error_message', 'Vui lòng đăng ký / đăng nhập tài khoản giải đấu trước khi tìm trận giải.');
                return;
            }

            if (waitingTournamentPlayer && waitingTournamentPlayer.id !== socket.id) {
                const player1 = waitingTournamentPlayer;
                const player2 = socket;
                waitingTournamentPlayer = null;
                startMatchRoom(player1, player2, 'tournament');
            } else {
                waitingTournamentPlayer = socket;
                socket.emit('waiting_for_match', {
                    mode: 'tournament',
                    message: 'Đang tìm đối thủ đấu giải...'
                });
            }
        } else {
            if (waitingCasualPlayer && waitingCasualPlayer.id !== socket.id) {
                const player1 = waitingCasualPlayer;
                const player2 = socket;
                waitingCasualPlayer = null;
                startMatchRoom(player1, player2, 'casual');
            } else {
                waitingCasualPlayer = socket;
                socket.emit('waiting_for_match', {
                    mode: 'casual',
                    message: 'Đang tìm đối thủ đấu thường...'
                });
            }
        }
    });

    socket.on('create_custom_room', () => {
        const roomId = `custom_${Math.floor(1000 + Math.random() * 9000)}`;
        rooms.set(roomId, {
            mode: 'casual',
            game: new Chess(),
            players: { white: socket.id, black: null },
            emails: { white: null, black: null }
        });
        socket.join(roomId);
        socket.emit('custom_room_created', { roomId, color: 'white', mode: 'casual' });
    });

    socket.on('join_custom_room', (data) => {
        const { roomId } = data || {};
        const room = rooms.get(roomId);

        if (room && !room.players.black) {
            room.players.black = socket.id;
            socket.join(roomId);

            io.to(room.players.white).emit('match_found', {
                roomId,
                color: 'white',
                fen: room.game.fen(),
                mode: room.mode || 'casual'
            });
            io.to(socket.id).emit('match_found', {
                roomId,
                color: 'black',
                fen: room.game.fen(),
                mode: room.mode || 'casual'
            });
        } else {
            socket.emit('error_message', 'Phòng không tồn tại hoặc đã đủ người!');
        }
    });

    socket.on('make_move', (data) => {
        const { roomId, move } = data || {};
        const room = rooms.get(roomId);

        if (!room) return socket.emit('error_message', 'Phòng chơi không hợp lệ!');

        const game = room.game;
        const currentTurnColor = game.turn() === 'w' ? 'white' : 'black';

        if (room.players[currentTurnColor] !== socket.id) {
            return socket.emit('error_message', 'Chưa tới lượt của bạn!');
        }

        let moveResult = null;
        try {
            moveResult = game.move(move);
        } catch (e) {
            moveResult = null;
        }

        if (!moveResult) {
            return socket.emit('invalid_move', { message: 'Nước đi không hợp lệ!', currentFen: game.fen() });
        }

        io.to(roomId).emit('move_made', {
            move: moveResult,
            fen: game.fen(),
            turn: game.turn(),
            isCheck: game.inCheck(),
            isGameOver: game.isGameOver(),
            mode: room.mode
        });

        if (game.isGameOver()) {
            let reason = "Game Over";
            let winnerColor = null;

            if (game.isCheckmate()) {
                reason = "Checkmate";
                winnerColor = currentTurnColor;
            } else if (game.isDraw()) {
                reason = "Draw";
            }

            io.to(roomId).emit('game_over', {
                reason,
                winner: winnerColor,
                mode: room.mode
            });

            // Chỉ cộng / trừ điểm rank khi là phòng đấu giải
            if (room.mode === 'tournament' && winnerColor && room.emails) {
                const winnerEmail = room.emails[winnerColor] || null;
                const loserColor = winnerColor === 'white' ? 'black' : 'white';
                const loserEmail = room.emails[loserColor] || null;
                applyMatchResult(winnerEmail, loserEmail);
            }

            rooms.delete(roomId);
        }
    });

    socket.on('disconnect', () => {
        console.log(`[Socket] Disconnected: ${socket.id}`);

        // 1. Nếu người chơi đang ở hàng chờ tìm trận (thường hoặc giải)
        removeFromQueues(socket.id);

        // 2. Kiểm tra xem người ngắt kết nối có đang ở trong phòng chơi nào không
        for (const [roomId, room] of rooms.entries()) {
            const { white, black } = room.players;

            if (white === socket.id || black === socket.id) {
                const disconnectedColor = (white === socket.id) ? 'white' : 'black';
                const winnerColor = (disconnectedColor === 'white') ? 'black' : 'white';

                io.to(roomId).emit('game_over', {
                    reason: 'opponent_disconnected',
                    winner: winnerColor,
                    mode: room.mode,
                    message: 'Đối thủ đã thoát trận. Bạn đã chiến thắng!'
                });

                // Chỉ cộng / trừ điểm rank khi là phòng đấu giải
                if (room.mode === 'tournament' && room.emails) {
                    const winnerEmail = room.emails[winnerColor] || null;
                    const loserEmail = room.emails[disconnectedColor] || null;
                    applyMatchResult(winnerEmail, loserEmail);
                }

                rooms.delete(roomId);
                break;
            }
        }
    });
});

function formatEmailForFirebaseKey(email) {
    return String(email || '')
        .trim()
        .toLowerCase()
        .split('@')[0]
        .replace(/\./g, '_');
}

async function loadRankFromFirebase() {
  try {
    const snapshot = await get(ref(db, 'chess_ranks'));
    if (!snapshot.exists()) return;

    const data = snapshot.val() || {};
    const remotePlayers = data.players && typeof data.players === 'object' ? data.players : {};
    const restoredPlayers = {};

    for (const [key, pData] of Object.entries(remotePlayers)) {
      if (!pData || typeof pData !== 'object') continue;
      const email = String(pData.email || key).trim().toLowerCase();
      if (!email) continue;

      restoredPlayers[email] = {
        email,
        points: Number(pData.points) || 0,
        season: Number(pData.season) || Number(data.currentSeason) || getCurrentSeason(),
        wins: Number(pData.wins) || 0,
        losses: Number(pData.losses) || 0,
        registeredAt: Number(pData.registeredAt) || Date.now()
      };
    }

    if (Object.keys(restoredPlayers).length > 0) {
      players = { ...players, ...restoredPlayers };
      savePlayers();
    }

    if (data.currentSeason && lastSeason === null) {
      lastSeason = Number(data.currentSeason);
      saveMeta(lastSeason);
    }

    console.log(`[Firebase] Loaded ${Object.keys(restoredPlayers).length} players from chess_ranks`);
  } catch (err) {
    console.error('[Firebase] Load error:', err.message);
  }
}

// Tự động upload rank lên Firebase mỗi 1 phút
setInterval(() => {
    console.log('[Firebase] Scheduled upload...');
    uploadRankToFirebase();
}, 60 * 1000);

async function startServer() {
    await loadRankFromFirebase();
    resetAllIfNewSeason();

    server.listen(PORT, () => {
        console.log(`Server is running on port ${PORT}`);
    });
}

startServer();
