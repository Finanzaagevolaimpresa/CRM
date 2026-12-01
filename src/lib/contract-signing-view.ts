/** Standalone recipient view: no CRM layout, analytics, embedded PDF,
 * third-party resource, export endpoint, or token in the request URL. */
export function contractSigningHtml(nonce: string) {
  return '<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>FAI · Contratto personale</title>' +
    '<style>body{margin:0;background:#f3f6f7;color:#152943;font:17px system-ui}main{max-width:900px;margin:40px auto;padding:32px;background:white;border-radius:20px}h1{color:#175b45}label{display:block;margin:20px 0}input{padding:12px;border:1px solid #9aabba;border-radius:8px}button{padding:14px 22px;background:#175b45;color:white;border:0;border-radius:10px;font-weight:bold;cursor:pointer}pre{white-space:pre-wrap;font:inherit;line-height:1.75;border-block:1px solid #ccd7df;padding:24px 0}#status{padding:12px;background:#f0f5f4}.note{font-size:14px;color:#526174}@media print{body{display:none!important}}</style></head><body><main>' +
    '<p>FINANZA AGEVOLA IMPRESA</p><h1>Il tuo contratto</h1><p class="note">Ambiente di prova: la firma è simulata e non è una firma digitale qualificata.</p>' +
    '<p id="status" role="status">Verifica la tua email per leggere la versione che ti è stata riservata.</p>' +
    '<form id="request"><label>Email destinataria <input id="email" type="email" autocomplete="email" required></label><button>Ricevi codice personale</button></form>' +
    '<form id="verify" hidden><label>Codice ricevuto per email <input id="code" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" autocomplete="one-time-code" required></label><button>Verifica e leggi</button></form>' +
    '<section id="document" hidden><h2>Versione invitata</h2><p id="recipient"></p><pre id="content"></pre><form id="sign"><label>Nome del firmatario <input id="name" required></label>' +
    '<label><input id="consent" type="checkbox" required> Ho letto questa versione e confermo la firma simulata.</label><button>Conferma firma simulata</button></form></section>' +
    '<script nonce="' + nonce + '">' + recipientScript + '</script></main></body></html>';
}
const recipientScript = String.raw`
(() => {
  let token = location.hash.slice(1), document = null;
  history.replaceState(null, '', location.pathname);
  // Opening another invitation in the same tab must discard the previous view
  // and run recipient admission again. Fragments never enter the HTTP URL.
  window.addEventListener('hashchange', () => { if (location.hash) location.reload(); });
  const el = id => window.document.getElementById(id);
  const status = text => { el('status').textContent = text; };
  async function send(payload) {
    const response = await fetch('/contract-signing', { method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload) });
    if (!response.ok) throw new Error('unavailable');
    return response.json();
  }
  function show(value) {
    document = value; el('request').hidden = true; el('verify').hidden = true; el('document').hidden = false;
    el('recipient').textContent = value.signerName + ' · ' + value.recipient;
    el('content').textContent = value.content; el('name').value = value.signerName;
    status('Leggi la versione completa prima di confermare la firma simulata.');
  }
  el('request').onsubmit = async event => {
    event.preventDefault();
    try { await send({action:'CODE', token, email:el('email').value}); el('request').hidden=true; el('verify').hidden=false; status('Inserisci il codice personale ricevuto nella casella di prova.'); }
    catch { status('Invito non disponibile o richiesta non confermata. Verifica destinatario, scadenza e stato del link.'); }
  };
  el('verify').onsubmit = async event => {
    event.preventDefault();
    try { show(await send({action:'VERIFY', token, code:el('code').value})); token=''; el('code').value=''; }
    catch { status('Codice non valido o scaduto. Dopo cinque errori occorre un nuovo codice.'); }
  };
  el('sign').onsubmit = async event => {
    event.preventDefault();
    const button=el('sign').querySelector('button'); button.disabled=true;
    try { await send({action:'SIGN', documentId:document.documentId, contentHash:document.contentHash, name:el('name').value, consent:el('consent').checked}); el('sign').hidden=true; status('Firma simulata registrata. Non è una firma qualificata. Originale ed evidenze sono conservati.'); }
    catch { status('Firma non confermata: verifica lo stato con il referente prima di riprovare.'); button.disabled=false; }
  };
  if (!token) send({action:'READ'}).then(show).catch(() => {el('request').hidden=true;status('Apri il link personale ricevuto dal tuo referente.');});
})();`;
