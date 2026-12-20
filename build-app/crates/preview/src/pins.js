// Comment pins for Surfers Build's preview window. Press Pin, then anywhere on the page to drop a numbered note;
// Send posts every note to the job as one message (the same words Surfers uses, artifactMessage).
(() => {
  if (window.__surfersPins) return;
  window.__surfersPins = true;
  const pins = [];
  let pinning = false;
  const css = `
  .sb-bar{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483647;display:flex;gap:8px;align-items:center;
    padding:6px;border-radius:999px;background:#181C24;color:#E8EBF2;font:13px -apple-system,system-ui,sans-serif;box-shadow:0 16px 40px rgba(0,0,0,.35)}
  .sb-bar button{all:unset;cursor:pointer;height:28px;padding:0 12px;border-radius:999px;background:#222834;color:#E8EBF2;display:flex;align-items:center}
  .sb-bar button.on,.sb-bar button.primary{background:#8FA8FF;color:#0A0C10}
  .sb-bar input{all:unset;width:220px;height:28px;padding:0 12px;border-radius:999px;background:#101319;color:#E8EBF2}
  .sb-pin{position:absolute;z-index:2147483646;width:24px;height:24px;margin:-12px 0 0 -12px;border-radius:50%;background:#8FA8FF;color:#0A0C10;
    font:600 12px -apple-system,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,.4)}
  .sb-note{position:absolute;z-index:2147483647;margin:16px 0 0 -12px;display:flex;gap:6px;padding:6px;border-radius:14px;background:#181C24;box-shadow:0 16px 40px rgba(0,0,0,.35)}
  .sb-note input{all:unset;width:240px;height:28px;padding:0 10px;border-radius:999px;background:#101319;color:#E8EBF2;font:13px -apple-system,system-ui,sans-serif}
  body.sb-pinning, body.sb-pinning *{cursor:crosshair!important}`;
  const style = document.createElement('style');
  style.textContent = css;
  document.documentElement.appendChild(style);

  const bar = document.createElement('div');
  bar.className = 'sb-bar';
  const pinBtn = document.createElement('button');
  pinBtn.textContent = 'Pin a note';
  const text = document.createElement('input');
  text.placeholder = 'Anything else about it';
  const send = document.createElement('button');
  send.className = 'primary';
  const status = document.createElement('span');
  status.style.padding = '0 8px';
  const refresh = () => {
    const n = pins.filter((p) => p.note.trim()).length;
    send.textContent = n ? `Send ${n} note${n === 1 ? '' : 's'}` : 'Send';
  };
  refresh();
  bar.append(pinBtn, text, send, status);
  const mount = () => document.body && !bar.isConnected && document.body.appendChild(bar);
  mount();
  document.addEventListener('DOMContentLoaded', mount);

  pinBtn.onclick = (e) => {
    e.stopPropagation();
    pinning = !pinning;
    pinBtn.classList.toggle('on', pinning);
    document.body.classList.toggle('sb-pinning', pinning);
  };

  /** What the page says is there, like the "Continue" button. Empty when there's nothing to name. */
  const what = (el) => {
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const t = (e.getAttribute('aria-label') || e.innerText || '').trim().replace(/\s+/g, ' ');
      const tag = e.tagName.toLowerCase();
      const kind = tag === 'button' || e.getAttribute('role') === 'button' ? 'button' : tag === 'a' ? 'link' : /^h[1-6]$/.test(tag) ? 'heading' : tag === 'input' || tag === 'textarea' ? 'field' : tag === 'img' ? 'picture' : '';
      if (kind && (t || tag === 'img')) return t ? `the "${t.slice(0, 40)}" ${kind}` : `the ${kind}`;
    }
    return '';
  };

  document.addEventListener(
    'click',
    (e) => {
      if (!pinning || bar.contains(e.target) || (e.target.closest && e.target.closest('.sb-note'))) return;
      e.preventDefault();
      e.stopPropagation();
      const x = e.pageX, y = e.pageY;
      const pin = { x: Math.min(1, Math.max(0, x / document.documentElement.scrollWidth)), y, what: what(e.target), note: '' };
      pins.push(pin);
      const dot = document.createElement('div');
      dot.className = 'sb-pin';
      dot.textContent = String(pins.length);
      dot.style.left = x + 'px';
      dot.style.top = y + 'px';
      const box = document.createElement('div');
      box.className = 'sb-note';
      box.style.left = x + 'px';
      box.style.top = y + 'px';
      const input = document.createElement('input');
      input.placeholder = `Note ${pins.length}` + (pin.what ? ` on ${pin.what}` : '');
      input.oninput = () => ((pin.note = input.value), refresh());
      input.onkeydown = (k) => {
        if (k.key === 'Enter' || k.key === 'Escape') box.remove();
      };
      box.append(input);
      document.body.append(dot, box);
      input.focus();
    },
    true,
  );

  send.onclick = () => {
    window.ipc.postMessage(JSON.stringify({ kind: 'send', pins, text: text.value }));
    status.textContent = 'Sending…';
  };
  window.__surfersSent = (ok, msg) => {
    status.textContent = msg;
    if (ok) {
      pins.length = 0;
      text.value = '';
      document.querySelectorAll('.sb-pin,.sb-note').forEach((n) => n.remove());
      refresh();
    }
  };
})();
