const fs = require('fs');
const { execSync } = require('child_process');
const path = require('path');
const https = require('https');
const http = require('http');

const isTermux = process.env.PREFIX && process.env.PREFIX.includes('termux');
const MUSIC_DIR = isTermux ? '/sdcard/Music/YTMusic' : path.join(__dirname, 'MyMusic');
const DB_FILE = isTermux ? path.join(MUSIC_DIR, 'database.json') : path.join(__dirname, 'database.json');
const METADATA_FILE = isTermux ? path.join(MUSIC_DIR, 'library_metadata.json') : path.join(__dirname, 'library_metadata.json');

// Find robust yt-dlp path on Termux
const getYtDlpPath = () => {
  if (isTermux) {
    const termuxPaths = [
      '/data/data/com.termux/files/usr/bin/yt-dlp',
      '/data/data/com.termux/files/home/.local/bin/yt-dlp',
      process.env.PREFIX ? path.join(process.env.PREFIX, 'bin', 'yt-dlp') : null
    ].filter(Boolean);

    for (const p of termuxPaths) {
      if (fs.existsSync(p)) {
        return p;
      }
    }
  }
  const pcBinPath = path.join(__dirname, 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  if (fs.existsSync(pcBinPath)) {
    return pcBinPath;
  }
  return 'yt-dlp';
};

const ytdlpExe = getYtDlpPath();

// Ensure database, metadata, and MyMusic directory exist
if (!fs.existsSync(MUSIC_DIR)) {
  fs.mkdirSync(MUSIC_DIR, { recursive: true });
}
if (!fs.existsSync(DB_FILE)) {
  fs.writeFileSync(DB_FILE, JSON.stringify([]));
}
if (!fs.existsSync(METADATA_FILE)) {
  fs.writeFileSync(METADATA_FILE, JSON.stringify({}));
}

async function runSync() {
  console.log(`\n[${new Date().toISOString()}] Starting YouTube Music Sync...`);

  let db = [];
  let metadata = {};
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (err) {
    console.error('Error reading database.json:', err);
    return;
  }
  try {
    metadata = JSON.parse(fs.readFileSync(METADATA_FILE, 'utf8'));
  } catch (err) {
    metadata = {};
  }

  const pythonExe = isTermux ? 'python' : path.join(__dirname, 'venv', 'Scripts', 'python.exe');

  // 1. Fetch liked and recently played songs from Python bridge
  console.log('Fetching liked and recently played songs from YouTube Music...');
  let pythonOutput;
  try {
    pythonOutput = execSync(`"${pythonExe}" fetch_liked.py`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (err) {
    const output = err.stdout || err.stderr || err.message;
    console.error('Error executing fetch_liked.py:', output);
    if (output.includes('twoColumnBrowseResultsRenderer') || output.includes('Sign in') || output.includes('No authentication found')) {
      console.error('\n>>> Authentication failed! <<<');
      console.error('Please run "python setup_auth.py" to refresh your session.\n');
    }
    return;
  }

  let result;
  try {
    result = JSON.parse(pythonOutput);
  } catch (err) {
    console.error('Error parsing Python output:', pythonOutput);
    return;
  }

  if (result.error) {
    console.error('Python bridge error:', result.error);
    return;
  }

  const songs = result.songs || [];
  const likedSongs = result.liked_songs || [];
  const historySongs = result.history_songs || [];
  console.log(`Fetched ${likedSongs.length} liked tracks & ${historySongs.length} recent plays from YouTube Music.`);

  const likedIds = new Set(likedSongs.map(s => s.id));
  const historyIds = new Set(historySongs.map(s => s.id));

  // Determine metadata updates for already downloaded songs
  let metadataUpdated = false;
  for (const song of likedSongs.concat(historySongs)) {
    if (db.includes(song.id)) {
      const existing = metadata[song.id] || {};
      
      // Case A: Upgrade from recent to liked
      if (likedIds.has(song.id) && existing.source === 'recent') {
        metadata[song.id] = {
          ...existing,
          title: song.title,
          artist: song.artist,
          thumbnail: song.thumbnail,
          source: 'liked'
        };
        metadataUpdated = true;
      }
      // Case B: Renew recent song lease
      else if (!likedIds.has(song.id) && historyIds.has(song.id) && existing.source === 'recent') {
        metadata[song.id] = {
          ...existing,
          title: song.title,
          artist: song.artist,
          thumbnail: song.thumbnail,
          addedAt: Date.now()
        };
        metadataUpdated = true;
      }
      // Case C: Missing metadata
      else if (!metadata[song.id]) {
        metadata[song.id] = {
          id: song.id,
          title: song.title,
          artist: song.artist,
          thumbnail: song.thumbnail,
          source: likedIds.has(song.id) ? 'liked' : 'recent',
          addedAt: Date.now()
        };
        metadataUpdated = true;
      }
    }
  }

  if (metadataUpdated) {
    fs.writeFileSync(METADATA_FILE, JSON.stringify(metadata, null, 2));
  }

  // 2. Find new songs
  const newSongs = songs.filter(song => !db.includes(song.id));
  
  if (newSongs.length > 0) {
    console.log(`Found ${newSongs.length} new songs. Starting download...`);
    newSongs.reverse(); 

    // 3. Download new songs via yt-dlp
    for (const song of newSongs) {
      console.log(`\nDownloading: ${song.title} (${song.id})`);
      const downloadUrl = `https://music.youtube.com/watch?v=${song.id}`;
      
      try {
        const cookiesPath = path.join(__dirname, 'cookies.txt');
        const ytdlpCmd = isTermux
          ? `"${ytdlpExe}" --cookies "${cookiesPath}" --js-runtimes node -f "ba/b" --write-thumbnail --convert-thumbnails jpg -o "${path.join(MUSIC_DIR, '%(title)s.%(ext)s')}" "${downloadUrl}"`
          : `"${ytdlpExe}" --cookies "${cookiesPath}" --js-runtimes node -x --audio-format mp3 --audio-quality 320K --write-thumbnail --convert-thumbnails jpg -o "${path.join(MUSIC_DIR, '%(title)s.%(ext)s')}" "${downloadUrl}"`;
        
        execSync(ytdlpCmd, { stdio: 'inherit' });
        
        // Add to database and save
        db.push(song.id);
        fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
        
        // Save metadata
        const isLiked = likedIds.has(song.id);
        metadata[song.id] = {
          id: song.id,
          title: song.title,
          artist: song.artist,
          thumbnail: song.thumbnail,
          source: isLiked ? 'liked' : 'recent',
          addedAt: Date.now()
        };
        fs.writeFileSync(METADATA_FILE, JSON.stringify(metadata, null, 2));
        
        console.log(`Successfully downloaded: ${song.title}`);
      } catch (err) {
        console.error(`Failed to download ${song.id}:`, err.message);
      }
    }
  } else {
    console.log('No new songs to download.');
  }

  // 4. Auto-deletion of expired 'recent' plays (> 7 days)
  console.log('Checking for expired recent plays (older than 7 days)...');
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  const now = Date.now();
  let deletedCount = 0;

  for (const [id, song] of Object.entries(metadata)) {
    if (song.source === 'recent' && (now - song.addedAt) > SEVEN_DAYS_MS) {
      const sanitizedTitle = song.title.replace(/[\\\/:*?"<>|]/g, '_');
      const audioExtensions = ['.mp3', '.m4a', '.webm', '.ogg', '.wav', '.opus', '.3gp'];
      const jpgPath = path.join(MUSIC_DIR, `${sanitizedTitle}.jpg`);

      try {
        for (const ext of audioExtensions) {
          const audioPath = path.join(MUSIC_DIR, `${sanitizedTitle}${ext}`);
          if (fs.existsSync(audioPath)) {
            fs.unlinkSync(audioPath);
          }
        }
        if (fs.existsSync(jpgPath)) {
          fs.unlinkSync(jpgPath);
        }
        
        db = db.filter(dbId => dbId !== id);
        delete metadata[id];
        deletedCount++;
        console.log(`🗑 Expired and deleted: ${song.title}`);
      } catch (err) {
        console.error(`Failed to delete expired song ${song.title}:`, err.message);
      }
    }
  }

  if (deletedCount > 0) {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
    fs.writeFileSync(METADATA_FILE, JSON.stringify(metadata, null, 2));
    console.log(`✓ Cleaned up ${deletedCount} expired recent play(s).`);
  } else {
    console.log('No expired recent plays to clean up.');
  }

  console.log(`\n[${new Date().toISOString()}] Sync complete.`);
}

module.exports = { runSync };

if (require.main === module) {
  runSync();
}
