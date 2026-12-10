'use strict';

const get = id => document.getElementById(id);
const form = get('registrationForm');
const first = get('first');
const second = get('second');
const api = '/api/registration';
let view;
let request;
let busy = false;
let refreshing = false;

function namesEntered() { return [first.value,second.value].map(name => name.trim()).filter(Boolean); }
function statusLabel(status) { return status === 'official' ? '正式' : '候補'; }

function item(number,name) {
    const row = document.createElement('li');
    row.className = 'name-row';
    const index = document.createElement('b');
    index.textContent = number;
    const label = document.createElement('span');
    label.textContent = name;
    row.append(index,label);
    return row;
}

function renderReview() {
    const names = namesEntered();
    const places = view ? ArenaRegistration.allocate(view,names.length) : [];
    const list = get('assignment');
    list.replaceChildren();
    get('review').hidden = !first.value.trim() || !places.length || form.hidden;
    get('partial').hidden = places.length >= names.length;
    get('swap').hidden = names.length !== 2;
    get('send').textContent = places.length < names.length ? '確認送出第一位' : '確認送出報名';
    places.forEach((place,index) => {
        const row = document.createElement('li');
        row.textContent = names[index] + ' · ' + statusLabel(place);
        list.append(row);
    });
    return {names:names.slice(0,places.length),expected:places};
}

function render() {
    const {official,waiting,capacity,waitCapacity,remaining,open,poster,poster2} = view;
    get('officialCount').textContent = official.length + '／' + capacity;
    get('remaining').textContent = String(remaining);
    get('waitCount').textContent = waiting.length + '／' + waitCapacity;
    const posters = get('registrationPosters');
    let count = 0;
    for (const [suffix,source] of [['',poster],['2',poster2]]) {
        const image = get('poster' + suffix);
        const button = get('posterLink' + suffix);
        const valid = typeof source === 'string' && (source.startsWith('data:image/jpeg;base64,') ||
            /^\/api\/registration-poster\?v=[a-f0-9-]{36}(?:&slot=2)?$/.test(source));
        button.hidden = !valid;
        if (!valid) continue;
        count++;
        if (image.getAttribute('src') !== source) image.src = source;
    }
    posters.hidden = count === 0;
    posters.dataset.count = String(count);
    const full = remaining === 0 && waiting.length >= waitCapacity;
    form.hidden = !open || full;
    get('availability').textContent = !open ? '目前未開放報名。' : full ? '報名及候補皆已額滿。' :
        remaining === 0 ? '正式名額已滿，目前開放候補。' : '報名開放中';
    get('officialTitle').textContent = '正式名單｜已報名 ' + official.length + ' 人';
    get('waitingTitle').textContent = '候補名單｜' + waiting.length + ' 人';
    const officialList = get('officialList');
    officialList.replaceChildren();
    if (!official.length) officialList.textContent = '目前尚無正式選手';
    else {
        const middle = Math.ceil(official.length/2);
        for (const [offset,names] of [[0,official.slice(0,middle)],[middle,official.slice(middle)]]) {
            const column = document.createElement('ol');
            names.forEach((name,index) => column.append(item(String(offset+index+1).padStart(2,'0'),name)));
            officialList.append(column);
        }
    }
    const waitingList = get('waitingList');
    waitingList.replaceChildren();
    if (!waiting.length) {
        const empty = document.createElement('li');
        empty.textContent = '目前無候補';
        waitingList.append(empty);
    }
    waiting.forEach((name,index) => waitingList.append(item('候補 ' + (index+1),name)));
    renderReview();
}

async function refresh() {
    if (refreshing || busy) return;
    refreshing = true;
    try {
        const response = await fetch(api,{cache:'no-store'});
        if (!response.ok) throw new Error('read');
        view = await response.json();
        if (!busy) render();
    } catch {
        if (!view) get('availability').textContent = '暫時無法讀取報名狀態，請稍後再試。';
    } finally { refreshing = false; }
}

form.oninput = renderReview;
get('swap').onclick = () => { [first.value,second.value] = [second.value,first.value]; renderReview(); };
form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !first.value.trim() || form.hidden) return;
    const payload = renderReview();
    if (!payload.names.length) return;
    const key = JSON.stringify(payload);
    if (request?.key !== key) request = {key,requestId:crypto.randomUUID()};
    busy = true;
    for (const id of ['send','swap','first','second']) get(id).disabled = true;
    const result = get('result');
    result.textContent = '報名送出中…';
    try {
        const response = await fetch(api,{
            method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({...payload,requestId:request.requestId})
        });
        const data = await response.json();
        if (!response.ok) { result.textContent = data.error; return; }
        result.textContent = '報名成功：' + data.result.map(entry => entry.name + ' · ' + statusLabel(entry.status)).join('、');
        form.reset();
        request = null;
    } catch { result.textContent = '未收到確認，請再送出一次查詢結果。'; }
    finally {
        busy = false;
        for (const id of ['send','swap','first','second']) get(id).disabled = false;
        renderReview();
        refresh();
    }
};
refresh();
setInterval(() => { if (!document.hidden) refresh(); },8000);
window.addEventListener('focus',refresh);
document.addEventListener('visibilitychange',() => { if (!document.hidden) refresh(); });

for (const suffix of ['', '2']) {
    get('posterLink' + suffix).onclick = () => {
        const image = get('poster' + suffix);
        get('posterFull').src = image.src;
        get('posterFull').alt = image.alt;
        get('posterDialog').showModal();
    };
}
