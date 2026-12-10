// Red Sea Digital — robô de notificações (Cloudflare Worker, roda a cada minuto)
// Lê as agendas no Firestore e manda um push (Firebase Cloud Messaging) na hora certa,
// mesmo com o Red Sea fechado.
//
// Configuração (painel da Cloudflare):
//   Secret  SA_JSON  → conteúdo do arquivo JSON da conta de serviço do Firebase
//   KV      STATE    → namespace KV (guarda o token do Google e o que já foi enviado)
//   Cron    * * * * *

const JANELA_TOLERANCIA_MS = 10 * 60 * 1000; // avisa até 10 min depois do horário (se o cron atrasar)

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(rodar(env, Date.now()).catch(e => console.log('ERRO', e && e.stack || e)));
  },
  async fetch(req, env) {
    return new Response('Red Sea push worker: ok', { status: 200 });
  },
};

// ---------- utilidades de tempo ----------
export function hojeNoFuso(tz, agoraMs) {
  const p = partes(tz, agoraMs);
  return p.year + '-' + p.month + '-' + p.day;
}
function partes(tz, ts) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ts));
  const o = {};
  f.forEach(x => (o[x.type] = x.value));
  return o;
}
export function localParaUtc(dataStr, horaStr, tz) {
  const [y, m, d] = dataStr.split('-').map(Number);
  const [h, mi] = horaStr.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const off = ts => {
    const o = partes(tz, ts);
    return Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute, o.second) - ts;
  };
  let t = guess - off(guess);
  t = guess - off(t);
  return t;
}
function diaSemana(dataStr) {
  return new Date(dataStr + 'T12:00:00Z').getUTCDay();
}

// ---------- quais avisos de um compromisso devem sair agora ----------
export function avisosDevidos(it, tz, agoraMs) {
  if (!it || it.feito || !it.data || !it.hora) return [];
  let data = it.data;
  if (it.repete) {
    const hoje = hojeNoFuso(tz, agoraMs);
    if (hoje < it.data) return [];
    const dow = diaSemana(hoje);
    const ok = it.repete === 'diario' || (it.repete === 'util' && dow >= 1 && dow <= 5) || (it.repete === 'semanal' && dow === diaSemana(it.data));
    if (!ok) return [];
    data = hoje;
  }
  const jaDisparado = it.notificado && it.data === data; // o app já tocou o alarme
  const tAgora = localParaUtc(data, it.hora, tz);
  const out = [];
  if (!jaDisparado && tAgora <= agoraMs && tAgora > agoraMs - JANELA_TOLERANCIA_MS) {
    out.push({ kind: 'agora', data, t: tAgora });
  }
  const antes = parseInt(it.antes) || 0;
  if (antes > 0 && !jaDisparado && !(it.avisadoAntes && it.data === data)) {
    const tAntes = tAgora - antes * 60000;
    if (tAntes <= agoraMs && agoraMs < tAgora && tAntes > agoraMs - JANELA_TOLERANCIA_MS) {
      out.push({ kind: 'antes', data, t: tAntes });
    }
  }
  return out;
}

// ---------- Firestore (REST) ----------
export function dec(v) {
  if (v == null) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(dec);
  if ('mapValue' in v) {
    const o = {}, f = v.mapValue.fields || {};
    for (const k in f) o[k] = dec(f[k]);
    return o;
  }
  return null;
}
function decDoc(doc) {
  const o = { _id: doc.name.split('/').pop() };
  const f = doc.fields || {};
  for (const k in f) o[k] = dec(f[k]);
  return o;
}
async function consulta(base, tokenG, structuredQuery) {
  const r = await fetch(base + ':runQuery', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + tokenG, 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery }),
  });
  if (!r.ok) throw new Error('Firestore ' + r.status + ': ' + (await r.text()).slice(0, 300));
  const arr = await r.json();
  return arr.filter(x => x.document).map(x => decDoc(x.document));
}

// ---------- autenticação Google (conta de serviço) ----------
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const b64uTxt = s => b64u(new TextEncoder().encode(s));
export async function assinarJwt(sa, agoraSeg) {
  const head = b64uTxt(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64uTxt(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', iat: agoraSeg, exp: agoraSeg + 3600,
  }));
  const pem = sa.private_key.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(head + '.' + claim));
  return head + '.' + claim + '.' + b64u(sig);
}
async function tokenGoogle(env, sa, agoraMs) {
  const c = await env.STATE.get('oauth', 'json');
  if (c && c.exp > agoraMs + 120000) return c.token;
  const jwt = await assinarJwt(sa, Math.floor(agoraMs / 1000));
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + jwt,
  });
  if (!r.ok) throw new Error('OAuth ' + r.status + ': ' + (await r.text()).slice(0, 300));
  const j = await r.json();
  await env.STATE.put('oauth', JSON.stringify({ token: j.access_token, exp: agoraMs + (j.expires_in || 3600) * 1000 }), { expirationTtl: 3500 });
  return j.access_token;
}

// ---------- envio do push ----------
async function enviar(pid, tokenG, tokenFcm, dados) {
  const r = await fetch('https://fcm.googleapis.com/v1/projects/' + pid + '/messages:send', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + tokenG, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: { token: tokenFcm, data: dados, webpush: { headers: { Urgency: 'high', TTL: '1800' } } } }),
  });
  if (r.ok) return { ok: true };
  const t = await r.text();
  return { ok: false, morto: /UNREGISTERED|NOT_FOUND/.test(t), erro: t.slice(0, 200) };
}
async function removerToken(base, pid, tokenG, uid, tok) {
  await fetch(base + ':commit', {
    method: 'POST', headers: { Authorization: 'Bearer ' + tokenG, 'Content-Type': 'application/json' },
    body: JSON.stringify({ writes: [{ transform: {
      document: 'projects/' + pid + '/databases/(default)/documents/usuarios/' + uid,
      fieldTransforms: [{ fieldPath: 'pushTokens', removeAllFromArray: { values: [{ stringValue: tok }] } }],
    } }] }),
  }).catch(() => {});
}

// ---------- rotina principal (1x por minuto) ----------
export async function rodar(env, agoraMs) {
  const sa = JSON.parse(env.SA_JSON);
  const pid = sa.project_id;
  const base = 'https://firestore.googleapis.com/v1/projects/' + pid + '/databases/(default)/documents';
  const tokenG = await tokenGoogle(env, sa, agoraMs);

  const usuarios = await consulta(base, tokenG, {
    from: [{ collectionId: 'usuarios' }],
    where: { fieldFilter: { field: { fieldPath: 'pushOn' }, op: 'EQUAL', value: { booleanValue: true } } },
    select: { fields: ['agenda', 'pushTokens', 'pushTz', 'agendaRecebida'].map(f => ({ fieldPath: f })) },
  });
  const porUid = {};
  usuarios.forEach(u => (porUid[u._id] = u));

  // compromissos criados na aba Agendamento (vão para analista e consultor, mesmo que ainda não tenham aberto o app)
  const ontem = new Date(agoraMs - 86400000).toISOString().slice(0, 10);
  const compart = await consulta(base, tokenG, {
    from: [{ collectionId: 'parciais' }],
    where: { fieldFilter: { field: { fieldPath: 'date' }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: ontem } } },
    select: { fields: ['tipo', 'date', 'hora', 'cliente', 'modelo', 'para', 'antes'].map(f => ({ fieldPath: f })) },
  }).catch(() => []);

  const tarefas = []; // {uid, item}
  usuarios.forEach(u => (u.agenda || []).forEach(it => tarefas.push({ uid: u._id, item: it })));
  // caixa de entrada direta (usuarios/{uid}.agendaRecebida)
  usuarios.forEach(u => Object.keys(u.agendaRecebida || {}).forEach(k => {
    const d = u.agendaRecebida[k];
    if (d && d.date && !compart.some(c => c._id === k)) compart.push(Object.assign({ _id: k, tipo: 'agendamento' }, d));
  }));
  compart.filter(d => d.tipo === 'agendamento' && Array.isArray(d.para)).forEach(d => {
    d.para.forEach(uid => {
      const u = porUid[uid];
      if (!u) return;
      const iid = 'agx_' + d._id;
      if ((u.agenda || []).some(it => it.id === iid)) return; // já está na agenda dele: ela cuida
      tarefas.push({ uid, item: {
        id: iid, titulo: '📞 Análise: ' + d.cliente + (d.modelo ? ' · ' + d.modelo : ''),
        data: d.date, hora: d.hora, antes: d.antes == null ? 30 : d.antes, repete: '',
      } });
    });
  });

  let enviados = 0;
  for (const { uid, item } of tarefas) {
    const u = porUid[uid];
    const tokens = (u && u.pushTokens) || [];
    if (!tokens.length) continue;
    const tz = u.pushTz || 'America/Sao_Paulo';
    for (const av of avisosDevidos(item, tz, agoraMs)) {
      const chave = [uid, item.id, av.data, item.hora, av.kind].join('|');
      if (await env.STATE.get(chave)) continue;
      await env.STATE.put(chave, '1', { expirationTtl: 172800 });
      const dados = av.kind === 'antes'
        ? { title: 'Daqui a pouco: ' + item.titulo, body: 'Começa às ' + item.hora + ' · Red Sea Digital', tag: 'ag-' + item.id, kind: 'antes' }
        : { title: '⏰ ' + item.titulo, body: 'Agora, ' + item.hora + ' · Red Sea Digital', tag: 'ag-' + item.id, kind: 'agora' };
      for (const tok of tokens) {
        const r = await enviar(pid, tokenG, tok, dados);
        if (r.ok) enviados++;
        else {
          console.log('falha no envio', uid, r.erro);
          if (r.morto) await removerToken(base, pid, tokenG, uid, tok);
        }
      }
    }
  }
  return { usuarios: usuarios.length, tarefas: tarefas.length, enviados };
}
