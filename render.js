// Gera, no GitHub Actions, as artes e o story em vídeo das notícias que estão na fila.
// Abre a página de desenho do próprio sistema: o resultado é igual ao do estúdio do painel.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SITE = (process.env.SITE_URL || '').replace(/\/$/, '');
const KEY = process.env.RENDER_KEY || '';
if (!SITE || !KEY) { console.error('Faltam SITE_URL ou RENDER_KEY.'); process.exit(1); }

const FPS = 30;
const chamar = async (rota, opcoes = {}) => {
  const r = await fetch(`${SITE}/render/api/${rota}`, {
    method: 'POST', signal: AbortSignal.timeout(120000), ...opcoes, headers: { authorization: `Bearer ${KEY}`, ...opcoes.headers },
  });
  if (!r.ok) throw new Error(`${rota.split('/')[0]}: o site respondeu ${r.status}`);
  return r;
};

if (process.argv.includes('--conferir')) {
  const { pendentes } = await (await chamar('pending')).json();
  console.log(`${pendentes} na fila.`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `pendentes=${pendentes}\n`);
  process.exit(0);
}

const { default: puppeteer } = await import('puppeteer-core');
const chrome = [
  process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => p && fs.existsSync(p));
if (!chrome) { console.error('Chrome não encontrado.'); process.exit(1); }

const comoTexto = async (job, tipo) => {
  if (!job[tipo]) return null;
  const r = await chamar(`file/${job.id}/${tipo}`, { method: 'GET' });
  return `data:${r.headers.get('content-type')};base64,${Buffer.from(await r.arrayBuffer()).toString('base64')}`;
};

async function gerar(pagina, job) {
  const [cover, logo, avatar] = await Promise.all(['cover', 'logo', 'avatar'].map((t) => comoTexto(job, t)));
  // A narração é um complemento: se o serviço de voz falhar, o vídeo sai com a trilha.
  const [fala, assinatura] = await Promise.all(['fala', 'assinatura'].map((t) => comoTexto(job, t).catch((e) => (console.error('Sem narração:', e.message), null))));
  const [foto1, foto2, foto3] = await Promise.all(['foto1', 'foto2', 'foto3'].map((t) => comoTexto(job, t)));
  // Música enviada pelo cliente; se não vier, o vídeo sai com a trilha composta.
  const trilhaDele = await comoTexto(job, 'trilha').catch(() => null);
  await pagina.evaluate((j) => window.ROArte.prepare(j), { ...job, cover, logo, avatar, fala, assinatura, foto1, foto2, foto3, trilha: trilhaDele });
  const quadro = async (nome, p, qualidade) => Buffer.from(await pagina.evaluate((n, x, q) => window.ROArte.frame(n, x, q), nome, p, qualidade), 'base64');
  const feed = await quadro('feed', 1, 0.92), story = await quadro('story', 1, 0.92);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-')), saida = path.join(dir, 'story.mp4'), trilha = path.join(dir, 'trilha.wav');
  try {
    // a página monta a trilha: a composta pelo sistema ou a que o cliente enviou
    const SEGUNDOS = await pagina.evaluate(() => window.ROArte.seconds);
    fs.writeFileSync(trilha, Buffer.from(await pagina.evaluate(() => window.ROArte.track()), 'base64'));
    // Cada fala entra no seu momento e a trilha abaixa para a voz ficar na frente.
    const tempos = await pagina.evaluate(() => window.ROArte.timing?.());
    const falas = [[fala, 0.8], [assinatura, tempos?.signAt]].filter(([audio, quando]) => audio && quando).map(([audio, quando], i) => {
      const arquivo = path.join(dir, `fala${i}.mp3`);
      fs.writeFileSync(arquivo, Buffer.from(audio.slice(audio.indexOf(',') + 1), 'base64'));
      return { arquivo, atraso: Math.round(quando * 1000) };
    });
    const som = falas.length
      ? ['-filter_complex', `[1:a]volume=0.4[m];${falas.map((f, i) => `[${i + 2}:a]adelay=${f.atraso}:all=1,volume=1.6[v${i}]`).join(';')};[m]${falas.map((f, i) => `[v${i}]`).join('')}amix=inputs=${falas.length + 1}:duration=first:normalize=0,alimiter=limit=0.95[a]`, '-map', '0:v', '-map', '[a]']
      : ['-af', 'volume=1.5'];
    // cada quadro vai direto para o ffmpeg: o tempo do vídeo não depende da velocidade da máquina
    const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-',
      '-i', trilha, ...falas.flatMap((f) => ['-i', f.arquivo]), ...som, '-ar', '44100', '-ac', '2', '-t', String(SEGUNDOS), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21',
      '-vf', 'scale=in_range=full:out_range=tv,format=yuv420p', '-color_range', 'tv', '-r', String(FPS), '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', saida], { stdio: ['pipe', 'inherit', 'inherit'] });
    const acabou = new Promise((ok, no) => { ff.on('error', no); ff.on('close', (c) => (c === 0 ? ok() : no(new Error(`ffmpeg saiu com ${c}`)))); });
    acabou.catch(() => {});
    ff.stdin.on('error', () => { /* o motivo aparece em "acabou" */ });
    for (let i = 0; i < FPS * SEGUNDOS && ff.exitCode === null; i++) {
      const quadroDoVideo = Buffer.from(await pagina.evaluate((t) => window.ROArte.video(t), i / FPS), 'base64');
      if (!ff.stdin.write(quadroDoVideo)) await Promise.race([new Promise((ok) => ff.stdin.once('drain', ok)), acabou]);
    }
    ff.stdin.end();
    await acabou;
    const form = new FormData();
    form.append('feed', new Blob([feed], { type: 'image/jpeg' }), 'feed.jpg');
    form.append('story', new Blob([story], { type: 'image/jpeg' }), 'story.jpg');
    form.append('video', new Blob([fs.readFileSync(saida)], { type: 'video/mp4' }), 'story.mp4');
    if (process.env.GUARDAR) for (const [n, v] of form) fs.writeFileSync(path.join(process.env.GUARDAR, `${n}${path.extname(v.name)}`), Buffer.from(await v.arrayBuffer()));
    await chamar(`result/${job.id}?attempt=${job.attempt}`, { body: form });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const navegador = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const limite = Date.now() + 9 * 60e3;
let feitos = 0, falhas = 0;
try {
  const pagina = await navegador.newPage();
  await pagina.goto(`${SITE}/arte.html`, { waitUntil: 'networkidle0', timeout: 60000 });
  await pagina.waitForFunction(() => !!window.ROArte, { timeout: 30000 });
  while (Date.now() < limite && falhas < 3) {
    const { job } = await (await chamar('next')).json();
    if (!job) break;
    try { await gerar(pagina, job); console.log('Peças criadas:', job.id); feitos++; } catch (e) {
      console.error('Falhou:', job.id, e.message); falhas++;
      await chamar(`fail/${job.id}?attempt=${job.attempt}`, { body: e.message }).catch(() => {});
    }
  }
} finally { await navegador.close(); }
console.log(`Pronto: ${feitos} notícia(s)${falhas ? `, ${falhas} falha(s)` : ''}.`);
process.exit(falhas && !feitos ? 1 : 0);
