/* Temporary tournament relay. The shared Firebase stores ciphertext only. */
const ArenaRefereeRelay = (() => {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const utf8 = new TextEncoder();
    const decode = new TextDecoder();
    const digest = value => crypto.subtle.digest('SHA-256', utf8.encode(value));
    const encode = bytes => {
        let result = '';
        for (let i = 0; i < bytes.length; i += 8192) result += String.fromCharCode(...bytes.subarray(i, i + 8192));
        return btoa(result);
    };
    const bytes = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
    const random = (size = 16) => Array.from(crypto.getRandomValues(new Uint8Array(size)), byte => alphabet[byte & 31]).join('');

    function numericCode() {
        const sample = new Uint32Array(1);
        do { crypto.getRandomValues(sample); } while (sample[0] >= 4294000000);
        return String(sample[0] % 1000000).padStart(6, '0');
    }

    const validInvite = value => /^[A-HJ-NP-Z2-9]{24}$/.test(value);
    async function open(root, invite, code) {
        if (!validInvite(invite) || !/^\d{6}$/.test(code)) throw new Error('invalid-code');
        const secret = invite + ':' + code;
        const [name, material] = await Promise.all([digest('a7-room-v2:' + secret), digest('a7-key-v2:' + secret)]);
        const room = Array.from(new Uint8Array(name), byte => byte.toString(16).padStart(2, '0')).join('');
        const serverKey = Array.from(new Uint8Array(material), byte => byte.toString(16).padStart(2, '0')).join('');
        return resume(root, room, serverKey);
    }
    async function resume(root, room, serverKey) {
        if (!/^[a-f0-9]{64}$/.test(room) || !/^[a-f0-9]{64}$/.test(serverKey)) throw new Error('invalid-relay');
        const material = Uint8Array.from(serverKey.match(/../g), byte => parseInt(byte, 16));
        const key = await crypto.subtle.importKey('raw', material, {name:'AES-GCM'}, false, ['encrypt','decrypt']);
        return {
            room,
            serverKey,
            ref: root.child('refereeTemporary/' + room),
            async pack(value, context) {
                const iv = crypto.getRandomValues(new Uint8Array(12));
                const raw = await crypto.subtle.encrypt(
                    {name:'AES-GCM',iv,additionalData:utf8.encode(context)},key,utf8.encode(JSON.stringify(value)));
                const encoded = new Uint8Array(iv.length + raw.byteLength);
                encoded.set(iv);
                encoded.set(new Uint8Array(raw), iv.length);
                return encode(encoded);
            },
            async unpack(value, context) {
                if (typeof value !== 'string' || value.length > 300000) throw new Error('invalid-relay');
                const raw = bytes(value);
                const plain = await crypto.subtle.decrypt(
                    {name:'AES-GCM',iv:raw.slice(0,12),additionalData:utf8.encode(context)},key,raw.slice(12));
                return JSON.parse(decode.decode(plain));
            }
        };
    }
    function chooseCancellation(players, scores) {
        const dialog = document.createElement('dialog');
        dialog.style.cssText = 'margin:auto;max-width:min(26rem,calc(100% - 2rem));padding:1.25rem;border:1px solid #666;border-radius:1rem;background:#242428;color:#fff';
        const title = document.createElement('h2');
        title.textContent = '取消這場開打？';
        title.style.fontWeight = 'bold';
        const detail = document.createElement('p');
        detail.textContent = `${players[0]} ${scores[0]}：${scores[1]} ${players[1]}`;
        detail.style.margin = '.75rem 0';
        const form = document.createElement('form');
        form.method = 'dialog';
        form.style.cssText = 'display:flex;flex-wrap:wrap;gap:.5rem';
        for (const [value, label] of [['back','返回計分'],['keep','保留比分並取消'],['clear','清零並取消']]) {
            const button = document.createElement('button');
            button.value = value;
            button.textContent = label;
            button.autofocus = value === 'back';
            button.style.cssText = 'border:1px solid #777;border-radius:.5rem;padding:.5rem;color:#fff;background:#37373b';
            form.append(button);
        }
        dialog.append(title, detail, form);
        document.body.append(dialog);
        return new Promise(resolve => {
            dialog.addEventListener('close', () => {
                const choice = dialog.returnValue;
                dialog.remove();
                resolve(choice === 'keep' || choice === 'clear' ? choice : null);
            }, {once:true});
            dialog.showModal();
        });
    }

    return { random, numericCode, validInvite, open, resume, chooseCancellation };
})();
