'use strict';
const { firebaseFetch } = require('../lib/arena-firebase');
module.exports = async (request,response) => {
    if (request.method !== 'GET') return response.status(405).end();
    const version = request.query?.v;
    if (typeof version !== 'string' || !/^[a-f0-9-]{36}$/.test(version)) return response.status(404).end();
    const slot = request.query?.slot;
    if (slot !== undefined && slot !== '2') return response.status(404).end();
    try {
        const read = await firebaseFetch(slot === '2' ? '/registrationPoster2' : '/registrationPoster');
        if (!read.ok) throw new Error('Poster read failed');
        const poster = await read.json();
        if (poster?.version !== version || !['image/jpeg','image/png','image/webp'].includes(poster.type))
            return response.status(404).end();
        response.setHeader('Content-Type',poster.type);
        response.setHeader('X-Content-Type-Options','nosniff');
        response.setHeader('Cache-Control','no-store');
        return response.send(Buffer.from(poster.base64,'base64'));
    } catch {
        return response.status(503).end();
    }
};
