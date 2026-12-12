'use strict';

const arenaRegistrationAdmin = (() => {
    const get = id => document.getElementById(id);
    const settings = get('registrationManager');
    const waitlist = get('waitlistManager');
    const status = get('registrationAdminStatus');
    const waitStatus = get('waitlistAdminStatus');
    const switchButton = get('registrationOpen');
    const slots = [
        {n:1, key:'poster', node:'registrationPoster', suffix:''},
        {n:2, key:'poster2', node:'registrationPoster2', suffix:'&slot=2'}
    ];
    let pending = false;
    let waitSubscription;

    async function mutate(change, output = status, suppliedCloud = arenaCloud) {
        const cloud = suppliedCloud;
        if (!cloud || arenaCloud !== cloud || !cloud.hostAuthorized || !isCloudConnected) {
            const message = '請先登入主控並啟用雲端連線。';
            if (output) output.textContent = message; else showToast(message);
            return false;
        }
        if (pending) return false;
        pending = true;
        if (output) output.textContent = '處理中…';
        let issue;
        try {
            await cloud.tournamentWrites;
            if (arenaCloud !== cloud || !cloud.hostAuthorized) return false;
            const result = await cancelCloudHostMatch(cloud, snapshot => {
                const root = snapshot || {};
                issue = change(root);
                return issue ? undefined : root;
            });
            const message = result.committed ? '已儲存。' : issue || '資料已變動，請再試一次。';
            if (output) output.textContent = message; else showToast(message);
            if (result.committed && settings.open) renderSettings(result.snapshot.val()?.registration);
            return result.committed;
        } catch {
            if (output) output.textContent = '操作失敗，請確認雲端連線。';
            else showToast('操作失敗，請確認雲端連線。');
            return false;
        } finally { pending = false; }
    }

    function renderSettings(registration) {
        const config = ArenaRegistration.configOf(registration);
        switchButton.setAttribute('aria-checked',String(config.open));
        switchButton.textContent = config.open ? '報名開放中' : '報名已關閉';
        switchButton.className = 'rounded-lg border px-3 py-2 font-bold ' +
            (config.open ? 'bg-green-800 border-green-500' : 'bg-red-700 border-red-400');
        for (const {n,key} of slots) {
            get('registrationPosterPreview' + n).hidden = !config[key];
            const image = get('registrationPosterImage' + n);
            if (config[key]) image.src = config[key];
            else image.removeAttribute('src');
        }
    }

    get('openRegistrationManager').onclick = async () => {
        const cloud = arenaCloud;
        if (!cloud?.hostAuthorized) { showToast('請先登入主控並啟用雲端連線。'); return; }
        try {
            const data = (await cloud.root.child('registration').once('value')).val();
            if (arenaCloud !== cloud || !cloud.hostAuthorized || settings.open) return;
            const config = ArenaRegistration.configOf(data);
            get('registrationCapacity').value = config.capacity;
            get('registrationWaitCapacity').value = config.waitCapacity;
            for (const {n} of slots) get('registrationPoster' + n).value = '';
            status.textContent = '';
            get('registrationCopyHelp').hidden = true;
            renderSettings(data);
            settings.showModal();
        } catch { showToast('無法讀取報名設定。'); }
    };
    switchButton.onclick = async () => {
        const cloud = arenaCloud;
        if (!cloud?.hostAuthorized || !isCloudConnected) {
            status.textContent = '請先確認雲端已連線。';
            return;
        }
        if (pending) return;
        pending = true;
        switchButton.disabled = true;
        status.textContent = '正在更新報名開關…';
        const open = switchButton.getAttribute('aria-checked') !== 'true';
        try {
            const result = await cloud.root.child('registration/config').transaction(current => {
                if (arenaCloud !== cloud || !cloud.hostAuthorized) return;
                return {...ArenaRegistration.configOf({config:current}),open,published:open || current?.published || false};
            }, undefined, false);
            if (!result.committed) throw new Error('Registration switch was not committed');
            if (arenaCloud === cloud && settings.open) renderSettings({config:result.snapshot.val()});
            status.textContent = open ? '報名已開放。' : '報名已關閉。';
        } catch {
            status.textContent = '報名開關更新失敗，請確認連線後重試。';
        } finally {
            pending = false;
            switchButton.disabled = false;
        }
    };
    for (const {n,key,node} of slots) {
        get('registrationRemovePoster' + n).onclick = () => {
            if (!confirm('確定從公開報名頁移除海報 ' + n + '？')) return;
            mutate(root => {
                const registration = root.registration ||= {};
                registration.config = {...ArenaRegistration.configOf(registration), [key]:''};
                delete root[node];
            });
        };
    }
    get('copyRegistrationLink').onclick = async () => {
        const field = get('registrationShareUrl');
        const message = get('registrationCopyStatus');
        field.value = new URL('/register.html',location.href).href;
        get('registrationCopyHelp').hidden = false;
        message.textContent = '可長按網址並選擇「拷貝」。';
        try {
            await navigator.clipboard.writeText(field.value);
            message.textContent = '已複製報名連結。';
        } catch {
            field.focus();
            field.select();
            field.setSelectionRange(0,field.value.length);
            try {
                if (document.execCommand('copy')) message.textContent = '已複製報名連結。';
            } catch {
                // The visible URL remains available for manual copying.
            }
        }
    };

    async function readPoster(file) {
        if (file.size > 3 * 1024 * 1024 || !['image/jpeg','image/png','image/webp'].includes(file.type))
            throw new Error('請選擇 3 MB 以內的 JPG、PNG 或 WebP 原圖。');
        const bitmap = await createImageBitmap(file);
        bitmap.close();
        const data = await new Promise((resolve,reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error('無法讀取海報。'));
            reader.readAsDataURL(file);
        });
        return {type:file.type,version:crypto.randomUUID(),base64:data.slice(data.indexOf(',')+1)};
    }
    get('registrationSettings').onsubmit = async event => {
        event.preventDefault();
        const button = event.submitter;
        if (button.disabled) return;
        button.disabled = true;
        const cloud = arenaCloud;
        try {
            const capacity = Number(get('registrationCapacity').value);
            const waitCapacity = Number(get('registrationWaitCapacity').value);
            if (!Number.isInteger(capacity) || capacity < 1 || capacity > 200 ||
                !Number.isInteger(waitCapacity) || waitCapacity < 0 || waitCapacity > 100) return;
            const uploads = await Promise.all(slots.map(async slot => {
                const file = get('registrationPoster' + slot.n).files[0];
                return file ? {...slot, poster:await readPoster(file)} : null;
            }));
            const ok = await mutate(root => {
                const registration = root.registration ||= {};
                const old = ArenaRegistration.summary(registration,root.tournament?.players);
                if (capacity < old.official.length || waitCapacity < old.waiting.length) return '上限不得低於目前名單人數。';
                registration.config = {...ArenaRegistration.configOf(registration),capacity,waitCapacity};
                for (const upload of uploads) {
                    if (!upload) continue;
                    const {key,node,suffix,poster} = upload;
                    root[node] = poster;
                    registration.config[key] = '/api/registration-poster?v=' + poster.version + suffix;
                }
            },status,cloud);
            if (ok) for (const {n} of slots) get('registrationPoster' + n).value = '';
        } catch (error) { status.textContent = error.message; }
        finally { button.disabled = false; }
    };

    function renderWaitlist(root) {
        const target = get('registrationAdminList');
        target.replaceChildren();
        const summary = ArenaRegistration.summary(root?.registration,root?.tournament?.players);
        const entries = ArenaRegistration.entriesOf(root?.registration).filter(entry => entry.status === 'waitlist');
        const full = entries.length >= summary.waitCapacity;
        get('addWaitlistButton').disabled = full;
        get('waitlistCount').textContent = '候補 ' + entries.length + '／' + summary.waitCapacity + (full ? ' · 已額滿' : '');
        if (!entries.length) target.textContent = '目前無候補';
        entries.forEach((entry,index) => {
            const row = document.createElement('div');
            row.className = 'flex flex-wrap items-center gap-2 rounded bg-bey-dark p-2';
            const name = document.createElement('span');
            name.className = 'grow break-all';
            name.textContent = '候補 ' + (index+1) + ' · ' + entry.name;
            row.append(name);
            for (const [action,label] of [['promote','確認遞補'],['cancel','取消報名']]) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'rounded border px-2 py-1';
                button.textContent = label;
                button.disabled = action === 'promote' && !summary.remaining;
                button.onclick = () => {
                    if (confirm(label + '「' + entry.name + '」？')) mutate(root =>
                        ArenaRegistration.changeEntry(root,entry.id,action), waitStatus);
                };
                row.append(button);
            }
            target.append(row);
        });
    }
    get('addWaitlistForm').onsubmit = async event => {
        event.preventDefault();
        const field = get('waitlistName');
        const name = field.value;
        const id = 'WAIT_' + crypto.randomUUID();
        if (await mutate(root => ArenaRegistration.addWaitlist(root,name,id),waitStatus)) {
            if (field.value === name) field.value = '';
            waitStatus.textContent = '已加入候補。';
        }
    };
    get('openWaitlistManager').onclick = () => {
        const cloud = arenaCloud;
        if (!cloud?.hostAuthorized) { showToast('請先登入主控並啟用雲端連線。'); return; }
        waitStatus.textContent = '';
        get('waitlistName').value = '';
        get('waitlistCount').textContent = '正在讀取候補名單…';
        get('addWaitlistButton').disabled = true;
        get('registrationAdminList').replaceChildren();
        waitlist.showModal();
        const watcher = cloud.root.on('value',snapshot => renderWaitlist(snapshot.val()));
        waitSubscription = () => cloud.root.off('value',watcher);
    };
    waitlist.addEventListener('close',() => { waitSubscription?.(); waitSubscription = null; });

    async function removePlayer(id) {
        const player = players.find(item => item.id === id);
        if (!player || !confirm('確定移除「' + player.name + '」？')) return;
        return mutate(root => {
            if (root.registration?.entries?.[id]?.status === 'official')
                return ArenaRegistration.changeEntry(root,id,'cancel');
            if (root.tournament?.bracketData?.rounds?.some(round => round.some(match => match.p1?.id === id || match.p2?.id === id)))
                return '此選手已進入對戰表，請先處理賽程再移除。';
            const tournament = root.tournament;
            if (!tournament?.players?.some(item => item.id === id)) return '此選手已移除。';
            tournament.players = tournament.players.filter(item => item.id !== id);
        },null);
    }
    return {removePlayer};
})();
function deleteArenaRegistrationPlayer(id) {
    return arenaRegistrationAdmin.removePlayer(id);
}
