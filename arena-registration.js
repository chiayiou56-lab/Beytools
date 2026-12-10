'use strict';

const ArenaRegistration = (() => {
    const defaults = {open:false, capacity:25, waitCapacity:5, poster:'', poster2:''};
    const cleanName = value => typeof value === 'string' ? value.trim() : '';
    const validName = value => value.length > 0 && value.length <= 48 && !/[\u0000-\u001f\u007f]/.test(value);
    const nameKey = name => name.normalize('NFKC').toLocaleLowerCase('zh-Hant');
    const configOf = registration => ({...defaults, ...registration?.config});
    const entriesOf = registration => Object.values(registration?.entries || {}).filter(entry => entry.status !== 'cancelled')
        .sort((a,b) => a.sequence - b.sequence);
    function summary(registration, players = []) {
        const {open,capacity,waitCapacity,poster,poster2} = configOf(registration);
        const items = entriesOf(registration);
        const registered = items.filter(entry => entry.status === 'official');
        const byId = new Map(registered.map(entry => [entry.id,entry]));
        const included = new Set();
        const official = [];
        for (const player of players || []) {
            if (included.has(player.id)) continue;
            const entry = byId.get(player.id);
            if (!entry && player.registrationEntry) continue;
            official.push(entry?.name ?? player.name);
            included.add(player.id);
        }
        for (const entry of registered) {
            if (!included.has(entry.id)) official.push(entry.name);
        }
        const waiting = items.filter(entry => entry.status === 'waitlist').map(entry => entry.name);
        return {open,capacity,waitCapacity,poster,poster2,official,waiting,remaining:Math.max(0,capacity-official.length)};
    }
    function allocate(view, count) {
        const official = Math.min(count, view.remaining);
        const waiting = Math.min(count-official, Math.max(0,view.waitCapacity-view.waiting.length));
        return [...Array(official).fill('official'), ...Array(waiting).fill('waitlist')];
    }
    function syncPlayers(root, candidates) {
        if (!root?.registration) return candidates || [];
        const official = entriesOf(root.registration).filter(entry => entry.status === 'official');
        const byId = new Map(official.map(entry => [entry.id,entry]));
        const incoming = candidates || [];
        const seen = new Set();
        const players = incoming.filter(player => {
            if (player.registrationEntry && !byId.has(player.id)) return false;
            seen.add(player.id);
            return true;
        });
        for (const entry of official) {
            if (!seen.has(entry.id)) {
                const remote = root.tournament?.players?.find(player => player.id === entry.id);
                players.push(remote || {id:entry.id,name:entry.name,paid:false,registrationEntry:true});
            }
        }
        return players;
    }
    function register(root, {names, expected, requestId}, admin = false) {
        if (!Array.isArray(names) || names.length < 1 || names.length > 2 ||
            !names.every(name => validName(cleanName(name))) ||
            typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(requestId)) return {error:'請填寫有效的社群名稱。'};
        names = names.map(cleanName);
        const registration = root.registration ||= {};
        const entries = registration.entries ||= {};
        const existing = names.map((_,index) => entries['REG_'+requestId+'_'+index]);
        if (existing[0]) {
            if (!existing.every((entry,index) => entry?.name === names[index] && entry.status !== 'cancelled'))
                return {error:'此筆報名已處理，請重新確認名單。',status:409};
            return {result:existing.map(({name,status}) => ({name,status})),unchanged:true};
        }
        const view = summary(registration,root.tournament?.players);
        if (!admin && !view.open) return {error:'目前未開放報名。',status:409};
        const keys = names.map(nameKey);
        if (!admin && (new Set(keys).size !== keys.length ||
            [...view.official,...view.waiting].some(name => keys.includes(nameKey(name))))) {
            return {error:'此社群名稱已有報名紀錄，請聯繫主辦單位確認。',status:409};
        }
        const places = allocate(view,names.length);
        if (places.length !== names.length || (!admin && JSON.stringify(expected) !== JSON.stringify(places)))
            return {error:'可用名額已變動，請重新確認正式與候補名額。',status:409};
        let sequence = registration.sequence || 0;
        const result = names.map((name,index) => {
            const id = 'REG_'+requestId+'_'+index;
            const status = places[index];
            entries[id] = {id,name,status,sequence:++sequence};
            return {name,status};
        });
        registration.sequence = sequence;
        if (places.includes('official')) {
            root.tournament ||= {};
            root.tournament.players = syncPlayers(root,root.tournament.players);
        }
        return {result};
    }
    function addWaitlist(root, input, id) {
        const name = cleanName(input);
        if (!validName(name)) return '請填寫有效的選手名稱。';
        const view = summary(root.registration, root.tournament?.players);
        if ([...view.official, ...view.waiting].some(existing => nameKey(existing) === nameKey(name)))
            return '此選手已在正式或候補名單。';
        if (view.waiting.length >= view.waitCapacity) return '候補已額滿，無法加入。';
        const registration = root.registration ||= {};
        const entries = registration.entries ||= {};
        const sequence = (registration.sequence || 0) + 1;
        entries[id] = {id, name, status:'waitlist', sequence};
        registration.sequence = sequence;
        return null;
    }
    function changeEntry(root,id,action) {
        const entry = root.registration?.entries?.[id];
        if (!entry || entry.status === 'cancelled') return '此筆報名已變動。';
        if (action === 'promote') {
            if (entry.status !== 'waitlist' || !summary(root.registration,root.tournament?.players).remaining) return '目前沒有可遞補的正式名額。';
            entry.status = 'official';
        } else if (action === 'cancel') {
            const drawn = root.tournament?.bracketData?.rounds?.some(round =>
                round.some(match => match.p1?.id === id || match.p2?.id === id));
            if (entry.status === 'official' && drawn) return '此選手已進入對戰表，請先處理賽程再取消。';
            entry.status = 'cancelled';
        } else return '無法辨識這項操作。';
        root.tournament ||= {};
        root.tournament.players = syncPlayers(root,root.tournament.players);
        return null;
    }
    return {configOf,entriesOf,summary,allocate,syncPlayers,register,addWaitlist,changeEntry};
})();
if (typeof module !== 'undefined') module.exports = ArenaRegistration;
