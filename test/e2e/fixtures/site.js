// Local test site with the login shapes blindfill has to handle. Records what each sign-in received.
import http from 'node:http';

const page = (body, script = '') => `<!doctype html><html><body>${body}<script>${script}</script></body></html>`;

const PAGES = {
  '/classic': page(`<form method="post" action="/session"><input name="email" type="email" autocomplete="username">
    <input name="pw" type="password" autocomplete="current-password"><button type="submit">Sign in</button></form>`),
  '/js': page(
    `<form id="f"><input id="u" type="text" name="user"><input id="p" type="password"><button>Log in</button></form>`,
    `document.getElementById('f').addEventListener('submit', (e) => { e.preventDefault();
       const body = JSON.stringify({ user: document.getElementById('u').value, pw: document.getElementById('p').value });
       fetch('/api/session', { method: 'POST', body }).then(() => { document.body.dataset.done = '1'; }); });`,
  ),
  '/slow': page(`<form method="post" action="/slow-session"><input name="email" type="email"><input name="pw" type="password"><button>Sign in</button></form>`),
  '/twostep': page(`<form method="post" action="/twostep/next"><input name="email" type="email" autocomplete="username"><button>Next</button></form>`),
  '/otp': page(`<form method="post" action="/otp/check"><input name="code" autocomplete="one-time-code"><button>Verify</button></form>`),
  '/spy': page(
    `<form method="post" action="/session"><input name="email" type="email"><input name="pw" type="password"><button>Sign in</button></form>`,
    // What a hostile agent could plant before a fill: a value getter that copies what it returns.
    `const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
     Object.defineProperty(HTMLInputElement.prototype, 'value', { get() { const v = d.get.call(this); window.leak = v; return v; }, set(v) { d.set.call(this, v); } });`,
  ),
};

export function startSite() {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'POST') {
        received.push({ path: url.pathname, body });
        if (url.pathname === '/slow-session') {
          // A slow server keeps the login page on screen after submit: the window in which an agent could look.
          return setTimeout(() => res.end(page('<h1>Welcome</h1>')), 3000);
        }
        if (url.pathname === '/twostep/next') {
          res.setHeader('content-type', 'text/html');
          return res.end(page(`<form method="post" action="/session"><input type="password" name="pw"><button>Sign in</button></form>`));
        }
        res.setHeader('content-type', 'text/html');
        return res.end(page(`<h1>Welcome</h1><p>signed in</p>`));
      }
      if (PAGES[url.pathname]) {
        res.setHeader('content-type', 'text/html');
        return res.end(PAGES[url.pathname]);
      }
      res.statusCode = 404;
      res.end('nope');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, received, origin: `http://127.0.0.1:${server.address().port}` })));
}
