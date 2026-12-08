'use strict';
const crypto = require('node:crypto');
const databaseURL = 'https://fir-config-276df-default-rtdb.asia-southeast1.firebasedatabase.app';

let cachedToken;

async function firebaseToken() {
    const now = Math.floor(Date.now() / 1000);
    if (cachedToken?.expiresAt > now + 60) return cachedToken.value;
    const secret = process.env.BEYTOOLS_FIREBASE_SERVICE_ACCOUNT;
    if (!secret) throw new Error('credential_missing');
    let credentials;
    try { credentials = JSON.parse(secret); } catch { throw new Error('credential_invalid_json'); }
    if (credentials?.project_id !== 'fir-config-276df') throw new Error('credential_wrong_project');
    const tokenURL = 'https://oauth2.googleapis.com/token';
    const jsonPart = data => Buffer.from(JSON.stringify(data)).toString('base64url');
    const unsigned = jsonPart({alg:'RS256',typ:'JWT'}) + '.' + jsonPart({
        iss:credentials.client_email,aud:tokenURL,iat:now,exp:now + 3600,
        scope:'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email'
    });
    const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), credentials.private_key).toString('base64url');
    const response = await fetch(tokenURL,{
        method:'POST',
        body:new URLSearchParams({
            grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:unsigned + '.' + signature
        }),
        signal:AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error('Firebase OAuth rejected: ' + response.status);
    const token = await response.json();
    cachedToken = {value:token.access_token,expiresAt:now + token.expires_in};
    return cachedToken.value;
}

async function firebaseFetch(path, options = {}) {
    const token = await firebaseToken();
    return fetch(databaseURL + '/beytoolsArena' + path + '.json', {
        ...options,
        headers:{...options.headers,Authorization:'Bearer ' + token},
        signal:AbortSignal.timeout(5000)
    });
}

module.exports = { firebaseFetch };
