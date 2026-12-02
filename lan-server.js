import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');
const port = Number(process.env.PORT || 8080);
const clients = new Map();
const mime = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.png':'image/png', '.jpg':'image/jpeg',
  '.jpeg':'image/jpeg', '.gif':'image/gif', '.svg':'image/svg+xml',
  '.woff':'font/woff', '.woff2':'font/woff2', '.json':'application/json',
  '.ico':'image/x-icon', '.txt':'text/plain; charset=utf-8'
};

function sendJson(response, status, value) {
  response.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  response.end(JSON.stringify(value));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', chunk => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error('Request too large'));
        request.destroy();
      }
    });
    request.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); }
      catch (error) { reject(error); }
    });
    request.on('error', reject);
  });
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');

  if (url.pathname === '/__mp/poll' && request.method === 'GET') {
    const channel = url.searchParams.get('channel');
    const clientId = url.searchParams.get('clientId');
    if (!channel || !clientId) return sendJson(response, 400, {error:'Missing channel or clientId'});
    const key = channel + '::' + clientId;
    let client = clients.get(key);
    if (!client) {
      client = {channel, clientId, queue:[], lastSeen:Date.now()};
      clients.set(key, client);
    }
    client.lastSeen = Date.now();
    const messages = client.queue.splice(0, 100);
    return sendJson(response, 200, {messages});
  }

  if (url.pathname === '/__mp/send' && request.method === 'POST') {
    try {
      const body = await readBody(request);
      if (!body.channel || !body.clientId || !Object.prototype.hasOwnProperty.call(body, 'data'))
        return sendJson(response, 400, {error:'Invalid message'});
      const now = Date.now();
      clients.forEach(client => {
        if (client.channel === body.channel && client.clientId !== body.clientId && now - client.lastSeen < 15000) {
          if (client.queue.length < 200) client.queue.push(body.data);
        }
      });
      return sendJson(response, 200, {sent:true});
    } catch (error) {
      return sendJson(response, 400, {error:'Invalid request body'});
    }
  }

  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch (error) { return sendJson(response, 400, {error:'Invalid path'}); }
  if (pathname === '/') pathname = '/index.html';
  const file = path.resolve(root, '.' + pathname);
  if (!file.startsWith(root + path.sep) && file !== path.join(root, 'index.html'))
    return sendJson(response, 403, {error:'Forbidden'});
  fs.readFile(file, (error, content) => {
    if (error) return sendJson(response, 404, {error:'Not found. Run npm run lan to build the site first.'});
    response.writeHead(200, {
      'Content-Type':mime[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control':'no-cache'
    });
    response.end(content);
  });
});

setInterval(() => {
  const cutoff = Date.now() - 20000;
  clients.forEach((client, key) => { if (client.lastSeen < cutoff) clients.delete(key); });
}, 10000).unref();

server.listen(port, '0.0.0.0', () => {
  console.log('Micropolis LAN multiplayer is running.');
  console.log('On this PC: http://localhost:' + port);
  console.log('On other devices: open http://<HOST-PC-LAN-IP>:' + port);
  console.log('Keep this terminal open while playing. Only share this address with people on your trusted Wi-Fi network.');
});
