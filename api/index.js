import { showaiServer } from '../server.js';

const server = showaiServer({ accessKey: process.env.SHOWAI_ACCESS_KEY });

export default function handler(request, response) {
  return new Promise((resolve, reject) => {
    response.once('finish', resolve);
    response.once('error', reject);
    server.emit('request', request, response);
  });
}
