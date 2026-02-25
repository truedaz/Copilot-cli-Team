const express = require('express');
const fs = require('fs');
const path = require('path');
require('dotenv').config({path: path.join(__dirname, '.env')});

const app = express();
app.use(express.json());
app.use(express.static(__dirname));

const FRONTEND_ORIGINS = (process.env.DEV_FRONTEND_ORIGINS || 'http://localhost:3005,http://192.168.0.18:3005')
  .split(',')
  .map(v => v.trim())
  .filter(Boolean);
const CORS_METHODS = 'OPTIONS,GET,POST';
const CORS_ALLOWED_HEADERS = 'Content-Type,Authorization,X-Save-Token';

// Allow CORS for cross-origin fetches from dev hosts
app.use((req, res, next) => {
  const origin = req.get('origin');
  if (origin && FRONTEND_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', CORS_METHODS);
  res.setHeader('Access-Control-Allow-Headers', CORS_ALLOWED_HEADERS);
  if (req.method === 'OPTIONS') {
    if (origin && !FRONTEND_ORIGINS.includes(origin)) {
      return res.sendStatus(403);
    }
    return res.sendStatus(204);
  }
  next();
});

// Simple proxy to fetch AI-related news from Hacker News (Algolia) to avoid requiring a news API key
app.get('/api/news', async (req, res) => {
  try{
    const url = 'https://hn.algolia.com/api/v1/search?query=AI&tags=story&hitsPerPage=20';
    const fetchRes = await fetch(url);
    const json = await fetchRes.json();
    res.json(json);
  }catch(e){ res.status(500).json({error:'failed to fetch news'}) }
});

app.post('/api/save-key', (req, res) => {
  const { apiKey, voice } = req.body || {};
  if(!apiKey) return res.status(400).send('missing apiKey');
  // optional simple token-based protection: if SAVE_TOKEN env var is set, require header
  const saveToken = process.env.SAVE_TOKEN;
  if (saveToken) {
    const header = req.get('x-save-token') || '';
    if (header !== saveToken) return res.status(403).send('forbidden');
  }
  const envPath = path.join(__dirname, '.env');
  const lines = [];
  lines.push(`GOOGLE_API_KEY=${apiKey}`);
  if(voice) lines.push(`GOOGLE_VOICE=${voice}`);
  try{
    fs.writeFileSync(envPath, lines.join('\n'));
    // restrict permissions to owner read/write
    try { fs.chmodSync(envPath, 0o600); } catch(e) {}
    // update process.env for immediate use
    process.env.GOOGLE_API_KEY = apiKey;
    if(voice) process.env.GOOGLE_VOICE = voice;
    res.send('ok');
  }catch(e){ res.status(500).send('failed to save') }
});

app.post('/api/tts', async (req, res) => {
  const { text } = req.body || {};
  if(!text) return res.status(400).send('missing text');
  const apiKey = process.env.GOOGLE_API_KEY;
  if(!apiKey) return res.status(400).send('no api key configured on server');
  const voiceName = process.env.GOOGLE_VOICE || 'en-US-Wavenet-F';
  const voiceLanguageCode = voiceName.split('-').slice(0, 2).join('-') || 'en-US';
  const payload = {
    input: { text },
    voice: { languageCode: voiceLanguageCode, name: voiceName },
    audioConfig: { audioEncoding: 'MP3' }
  };
  try{
    const resp = await fetch(`https://texttospeech.googleapis.com/v1/text:synthesize?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if(!resp.ok){ const txt = await resp.text(); return res.status(502).send(txt) }
    const json = await resp.json();
    // json.audioContent is base64
    res.json({ audioContent: json.audioContent });
  }catch(e){ res.status(500).send('tts error') }
});

const PORT = Number(process.env.AI_NEWS_PORT || 3000);
app.listen(PORT, ()=> console.log(`AI News app listening on ${PORT}`));
