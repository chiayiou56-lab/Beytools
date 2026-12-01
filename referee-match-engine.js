'use strict';

// Shared by the online host relay and the server relay.
function arenaRefereeEngine(tournament) {
    let bracketData = tournament?.bracketData || {rounds:[]};
    let top3Data = tournament?.top3Data || {matches:[]};
    function releaseArenaRefereeMatch(match, playingKey) {
        delete match[playingKey];
        delete match.refereeUid;
        delete match.refereeScored;
        delete match.refereeRun;
        delete match.refereeProgressAt;
    }

    function refereeMatchHasRecord(match, stage) {
        return !!(match.refereeScored || match.fault1 || match.fault2 ||
            (stage === 'D' ? match.s1 || match.s2 : match.score1 || match.score2));
    }

    function matchProgress(match, stage) {
        return {
            score1:(stage === 'D' ? match.s1 : match.score1) || 0,
            score2:(stage === 'D' ? match.s2 : match.score2) || 0,
            fault1:match.fault1 || 0, fault2:match.fault2 || 0
        };
    }

    function setMatchProgress(match, stage, progress) {
        match[stage === 'D' ? 's1' : 'score1'] = progress.score1;
        match[stage === 'D' ? 's2' : 'score2'] = progress.score2;
        match.fault1 = progress.fault1;
        match.fault2 = progress.fault2;
    }

    function updateArenaRefereeProgress(match, request, stage) {
        const playingKey = stage === 'D' ? 'refereePlaying' : 'playing';
        if (!match[playingKey] || match.refereeUid !== request.uid || match.refereeRun !== request.run) {
            return {ok:false,message:'只有原本開打的裁判可以操作這場'};
        }
        if (request.kind === 'touch' && request.at < (match.refereeProgressAt || 0)) {
            return {ok:false,message:'已收到更新的比分'};
        }
        if (request.progress && (request.kind === 'touch' || request.clear === false)) {
            const {score1, score2, fault1, fault2} = request.progress;
            if (![score1, score2].every(n => Number.isInteger(n) && n >= 0 && n <= 999) ||
                ![fault1, fault2].every(n => n === 0 || n === 1)) {
                return {ok:false,message:'比分或失誤次數無效'};
            }
            setMatchProgress(match, stage, request.progress);
        }
        if (request.kind === 'touch') {
            match.refereeScored = true;
            match.refereeProgressAt = request.at;
            return {ok:true,message:''};
        }
        if (request.clear === true) setMatchProgress(match, stage, matchProgress({}, stage));
        else if (request.clear !== false && refereeMatchHasRecord(match, stage)) {
            return {ok:false,message:'已有計分或失誤紀錄，請由主控處理'};
        }
        releaseArenaRefereeMatch(match, playingKey);
        return {ok:true,message:'已取消開打，台位已釋放'};
    }

    function applyArenaRefereeRequest(data, request, authorized) {
        if (request.kind === 'correct' || request.kind === 'cancel-list') {
            return applyRefereeListAction(data, request, authorized);
        }
        if (request.stage === 'D') return applyFinalsRefereeRequest(data, request, authorized);
        const tournament = data.tournament;
        const bracket = tournament?.bracketData;
        const match = bracket?.rounds?.[request.round]?.[request.match];
        let error = '';
        let message = request.kind === 'start' ? '已開打' : '已確認勝者並晉級';
        const recent = Number.isFinite(request.at) && Math.abs(Date.now() - request.at) <= 90000;
        const sameMatch = bracket?.refereeEpoch && bracket.refereeEpoch === request.epoch &&
            cPlayable(match) && match.p1.id === request.p1 && match.p2.id === request.p2 &&
            match.station === request.station && match.stationSequence === request.sequence;
        if (!authorized) error = '裁判碼已過期或已停用，請重新輸入';
        else if (!recent || !sameMatch || match.winner) error = '賽程已變更或這場已結束，請重新選擇';
        else if (request.kind === 'start') {
            if (match.playing && (match.refereeUid !== request.uid || match.refereeRun !== request.run)) error = '這場正在計分';
            else {
                match.playing = true;
                match.refereeUid = request.uid;
                if (request.run) match.refereeRun = request.run;
            }
        } else if (request.kind === 'cancel' || request.kind === 'touch') {
            const result = updateArenaRefereeProgress(match, request, 'C');
            if (result.ok) message = result.message;
            else error = result.message;
        } else if (request.kind === 'finish' && match.playing && match.refereeUid === request.uid && match.refereeRun === request.run &&
            [1, 2].includes(request.winner) &&
            [request.score1, request.score2].every(score => Number.isInteger(score) && score >= 0 && score <= 999)) {
            match.score1 = request.score1;
            match.score2 = request.score2;
            match.fault1 = match.fault2 = 0;
            match.winner = match[`p${request.winner}`];
            releaseArenaRefereeMatch(match, 'playing');
            const localBracket = bracketData;
            try {
                bracketData = bracket;
                propagateBracketWinners();
            } finally {
                bracketData = localBracket;
            }
        } else {
            error = '請先由同一裁判開打，再送出有效比分與勝者';
        }
        if (!error) {
            data.public ||= {};
            data.public.cOpen = normalizePublicSettings(tournament.publicSettings).c;
            if (data.public.cOpen) data.public.bracketData = publicArenaBracket(bracket);
            else delete data.public.bracketData;
        }
        return {ok: !error, message: error || message};
    }

    function applyRefereeListAction(data, request, authorized) {
        const fail = message => ({ok:false,message});
        if (!authorized) return fail('裁判碼已過期或已停用，請重新輸入');
        const isFinal = request.stage === 'D';
        const {bracketData:bracket,top3Data:finals,publicSettings} = data.tournament || {};
        const match = isFinal ? finals?.matches?.[request.match] : bracket?.rounds?.[request.round]?.[request.match];
        const epoch = isFinal ? finals?.refereeEpoch : bracket?.refereeEpoch;
        if (!epoch || request.epoch !== epoch || (isFinal && !finals.refereeOpen) ||
            !Number.isFinite(request.at) || Math.abs(Date.now() - request.at) > 90000 ||
            !cPlayable(match) || match.p1.id !== request.p1 || match.p2.id !== request.p2) {
            return fail('場次已變更，請重新選擇');
        }

        const stage = isFinal ? 'D' : 'C';
        const playingKey = isFinal ? 'refereePlaying' : 'playing';
        const winner = isFinal ? match.winnerId : match.winner?.id;
        if (request.kind === 'cancel-list') {
            if (!match[playingKey] || winner != null || match.refereeRun !== request.run) {
                return fail('開打狀態已變更，請重新選擇');
            }
            releaseArenaRefereeMatch(match, playingKey);
        } else {
            const old = matchProgress(match, stage);
            if (winner == null || match[playingKey] || winner !== request.expected?.winner ||
                old.score1 !== request.expected?.score1 || old.score2 !== request.expected?.score2) {
                return fail('原結果已變更，請重新開啟更正');
            }
            if (![1,2].includes(request.winner) || ![request.score1,request.score2].every(
                score => Number.isInteger(score) && score >= 0 && score <= 999)) return fail('請填寫有效比分與勝者');
            const newWinner = match[`p${request.winner}`];
            if (winner !== newWinner.id) {
                if (!correctRefereeAdvancement(bracket, finals, request, newWinner)) {
                    return fail('更正會影響已開打的後續場次或決賽名單，請由主控處理');
                }
            }
            const corrected = isFinal ? finals.matches[request.match] : bracket.rounds[request.round][request.match];
            setMatchProgress(corrected, stage, {...old,score1:request.score1,score2:request.score2});
        }

        const settings = normalizePublicSettings(publicSettings);
        data.public ||= {};
        if (isFinal && settings.d) data.public.top3Data = publicArenaFinals(finals);
        if (!isFinal && settings.c) data.public.bracketData = publicArenaBracket(bracket);
        return {ok:true,message:request.kind === 'correct' ? '已更正結果' : '已取消開打，比分與失誤已保留'};
    }

    function correctRefereeAdvancement(bracket, finals, request, winner) {
        const isFinal = request.stage === 'D';
        const participantsChanged = (before, after) =>
            !sameCPlayer(before.p1, after.p1) || !sameCPlayer(before.p2, after.p2);
        if (isFinal) {
            const proposed = structuredClone(finals);
            proposed.matches[request.match].winnerId = winner.id;
            syncFourKnockout(proposed);
            if (finals.matches.some((match, index) => participantsChanged(match, proposed.matches[index]) &&
                (match.refereePlaying || match.winnerId != null || refereeMatchHasRecord(match,'D')))) return false;
            finals.matches = proposed.matches;
        } else {
            if (bracket.hasLegacyPairings && request.round < bracket.rounds.length - 1) return false;
            if (bracket.randomRounds && bracket.rounds.slice(request.round + 1).some(round =>
                round.some(match => match.playing || refereeMatchHasRecord(match,'C') ||
                    (cPlayable(match) && match.winner)))) return false;
            const proposed = structuredClone(bracket);
            proposed.rounds[request.round][request.match].winner = winner;
            const current = bracketData;
            try {
                bracketData = proposed;
                propagateBracketWinners();
            } finally {
                bracketData = current;
            }
            if (bracket.rounds.some((round, r) => round.some((match, m) =>
                (!proposed.rounds[r]?.[m] || participantsChanged(match, proposed.rounds[r][m])) &&
                (match.playing || refereeMatchHasRecord(match,'C') || (cPlayable(match) && match.winner))))) return false;
            const qualified = value => value.rounds.at(-1).flatMap(match => isCEntrant(match.winner) ? [String(match.winner.id)] : []).sort();
            if (arenaFinalsStarted(finals) && JSON.stringify(qualified(bracket)) !== JSON.stringify(qualified(proposed))) return false;
            bracket.rounds = proposed.rounds;
        }
        return true;
    }

    function applyFinalsRefereeRequest(data, request, authorized) {
        const tournament = data.tournament;
        const finals = tournament?.top3Data;
        const match = finals?.matches?.[request.match];
        const fail = message => ({ok:false,message});
        if (!authorized) return fail('裁判碼已過期或已停用，請重新輸入');
        if (!finals?.refereeOpen || finals.refereeEpoch !== request.epoch) return fail('主控尚未開放此決賽');
        if (!Number.isFinite(request.at) || Math.abs(Date.now() - request.at) > 90000 ||
            !cPlayable(match) || match.winnerId != null || match.p1.id !== request.p1 ||
            match.p2.id !== request.p2 || finalsRefereeStation(match) !== request.station) {
            return fail('配對、台號或結果已變更，請重新選擇');
        }
        if (request.kind === 'start') {
            const playerBusy = finals.matches.some(other => other !== match && other.refereePlaying &&
                [other.p1?.id, other.p2?.id].some(id => id === match.p1.id || id === match.p2.id));
            if (playerBusy) return fail('參賽選手已有進行中的比賽');
            if (match.refereePlaying && (match.refereeUid !== request.uid || match.refereeRun !== request.run)) return fail('這場正在計分');
            match.refereePlaying = true;
            match.refereeUid = request.uid;
            if (request.run) match.refereeRun = request.run;
            return {ok:true,message:'決賽已開打'};
        }
        if (request.kind === 'cancel' || request.kind === 'touch') {
            const result = updateArenaRefereeProgress(match, request, 'D');
            if (result.ok && request.kind === 'cancel' && normalizePublicSettings(tournament.publicSettings).d) {
                data.public ||= {};
                data.public.top3Data = publicArenaFinals(finals);
            }
            return result;
        }
        if (request.kind !== 'finish' || !match.refereePlaying || match.refereeUid !== request.uid || match.refereeRun !== request.run ||
            ![1,2].includes(request.winner) || ![request.score1,request.score2].every(
                score => Number.isInteger(score) && score >= 0 && score <= 999)) {
            return fail('請先由同一裁判開打，再送出有效比分與勝者');
        }
        match.s1 = request.score1;
        match.s2 = request.score2;
        match.fault1 = match.fault2 = 0;
        match.winnerId = match[`p${request.winner}`].id;
        releaseArenaRefereeMatch(match, 'refereePlaying');
        syncFourKnockout(finals);
        data.public ||= {};
        data.public.dOpen = tournament.publicSettings?.d === true;
        if (data.public.dOpen) data.public.top3Data = publicArenaFinals(finals);
        else delete data.public.top3Data;
        return {ok:true,message:'決賽結果已確認'};
    }

    function publicArenaFinals(finals) {
        const {refereeOpen, refereeEpoch, ...published} = finals;
        published.matches = (finals.matches || []).map(({refereeUid, refereePlaying, refereeScored, refereeRun, refereeProgressAt, ...match}) => match);
        return published;
    }

    function validRefereeIdentity(uid) {
        return typeof uid === 'string' && /^[A-Za-z0-9_-]{20,128}$/.test(uid) && uid !== '__proto__';
    }

    function normalizePublicSettings(settings) {
        const d = settings?.d === true;
        return { c: !d && settings?.c === true, d };
    }

    function publicArenaBracket(bracket) {
        const { refereeEpoch, ...publicBracket } = bracket;
        publicBracket.rounds = (bracket.rounds || []).map(round =>
            round.map(({ refereeUid, refereeScored, refereeRun, refereeProgressAt, ...match }) => match));
        return publicBracket;
    }

    function isByePlayer(player) {
        return String(player?.id ?? '').startsWith('BYE_');
    }

    function isCEntrant(player) {
        return player?.id != null && player.id !== 'TBD' &&
            player.name !== 'TBD' && !isByePlayer(player);
    }

    function sameCPlayer(a, b) {
        return String(a?.id ?? '') === String(b?.id ?? '');
    }

    function resetCResult(match) {
        match.score1 = match.score2 = match.fault1 = match.fault2 = 0;
        match.winner = null;
        releaseArenaRefereeMatch(match, 'playing');
    }

    function cSourceLabel(previousRoundIndex, matchIndex) {
        const match = bracketData.rounds?.[previousRoundIndex]?.[matchIndex];
        return `第 ${previousRoundIndex + 1} 輪${cMatchVenue(match, matchIndex)}勝者`;
    }

    function cPlaceholder(roundIndex, matchIndex) {
        return { id: 'TBD', name: cSourceLabel(roundIndex, matchIndex) };
    }

    function propagateBracketWinners() {
        if (bracketData.randomRounds) {
            arenaAdvanceRandomRounds(bracketData);
            updateCStations();
            return;
        }
        const rounds = bracketData.rounds || [];
        rounds.forEach((round, rIdx) => round.forEach(match => {
            let changed = false;
            for (const side of [1, 2]) {
                const source = match[`source${side}`];
                if (!Number.isInteger(source) || rIdx === 0) continue;
                const feeder = rounds[rIdx - 1][source];
                const player = isCEntrant(feeder?.winner)
                    ? feeder.winner : cPlaceholder(rIdx - 1, source);
                const key = `p${side}`;
                changed ||= !sameCPlayer(match[key], player);
                match[key] = player;
            }
            if (changed) {
                resetCResult(match);
                if (rIdx > 0) {
                    delete match.station;
                    delete match.stationSequence;
                }
            }
            const { p1, p2 } = match;
            if (isByePlayer(p1) && isCEntrant(p2)) match.winner = p2;
            else if (isByePlayer(p2) && isCEntrant(p1)) match.winner = p1;
            else if (!isCEntrant(p1) || !isCEntrant(p2) || !isCEntrant(match.winner)) match.winner = null;
            else match.winner = sameCPlayer(match.winner, p1) ? p1
                : sameCPlayer(match.winner, p2) ? p2 : null;
        }));
        updateCStations();
    }

    function cPlayable(match) {
        return isCEntrant(match?.p1) && isCEntrant(match?.p2);
    }

    function cStationGames() {
        return (bracketData.rounds || []).flatMap((round, r) =>
            round.flatMap((match, m) => cPlayable(match) ? [{match, r, m}] : []));
    }

    function cMatchVenue(match, index) {
        if (match?.station && match.stationSequence) {
            return `第 ${match.station} 台・第 ${match.stationSequence} 場`;
        }
        return bracketData.stationCount ? `籤位 ${index + 1}` : `第 ${index + 1} 場`;
    }

    function nextCStationSequence(round, station) {
        return 1 + round.reduce((max, match) => match.station === station
            ? Math.max(max, match.stationSequence || 0) : max, 0);
    }

    function updateCStations() {
        const count = bracketData.stationCount;
        if (!count) return;
        for (const match of bracketData.rounds[0] || []) {
            if (!cPlayable(match)) {
                delete match.station;
                delete match.stationSequence;
            }
        }
        const games = cStationGames();
        const stations = Array.from({length: count}, (_, i) => i + 1);
        const counts = stations.map(station => games.filter(({match, r}) => r === 0 && match.station === station).length);
        for (const {match, r} of games) {
            if (r || match.station) continue;
            const i = counts.indexOf(Math.min(...counts));
            match.station = stations[i];
            counts[i]++;
        }
        const pendingCounts = stations.map(station => games.filter(({match,r}) =>
            match.station === station && (match.playing || (r > 0 && !match.winner))).length);
        for (const {match, r} of games) {
            if (!r || match.winner || match.station) continue;
            const stationIndex = pendingCounts.indexOf(Math.min(...pendingCounts));
            match.station = stations[stationIndex];
            pendingCounts[stationIndex]++;
        }
        for (const {match, r} of games) {
            if (match.station && !match.stationSequence) {
                match.stationSequence = nextCStationSequence(bracketData.rounds[r], match.station);
            }
        }
    }

    function arenaFinalsMatchTitle(index) {
        return top3Data.format === 'four_knockout'
            ? ['準決賽 ①','準決賽 ②','冠亞軍決定戰','季殿軍決定戰'][index]
            : top3Data.matches?.length === 1 ? '冠亞軍決定戰' : `循環賽・第 ${index+1} 場`;
    }

    function finalsRefereeStation(match) {
        return match.refereeStation ?? 1;
    }

    function syncFourKnockout(finals = top3Data) {
        if (finals.format !== 'four_knockout') return;
        const ms = finals.matches;
        const winner = m => m?.winnerId != null ? [m.p1,m.p2].find(p => p?.id === m.winnerId) || null : null;
        const loser = m => m?.winnerId != null ? [m.p1,m.p2].find(p => p && p.id !== m.winnerId) || null : null;
        [[winner(ms[0]),winner(ms[1])],[loser(ms[0]),loser(ms[1])]].forEach((pair,k) => {
            const m = ms[k+2];
            const oldKey = [m.p1?.id,m.p2?.id].join('|');
            const newKey = pair.map(p=>p?.id).join('|');
            if (oldKey !== newKey) {
                m.p1 = pair[0]; m.p2 = pair[1];
                m.s1 = 0; m.s2 = 0; m.winnerId = null;
                m.fault1 = m.fault2 = 0;
                releaseArenaRefereeMatch(m, 'refereePlaying');
            }
        });
    }

    function project(expiresAt) {
        const rounds = (bracketData.rounds || []).map(round => round.map(match => ({
            p1:match.p1 && {id:match.p1.id,name:match.p1.name},
            p2:match.p2 && {id:match.p2.id,name:match.p2.name},
            winner:match.winner && {id:match.winner.id,name:match.winner.name},
            drawGroup:match.drawGroup, station:match.station, stationSequence:match.stationSequence, playing:match.playing,
            refereeUid:match.refereeUid, run:match.refereeRun,
            hasRecord:refereeMatchHasRecord(match, 'C'), ...matchProgress(match, 'C')
        })));
        const finals = top3Data.refereeOpen ? {
            epoch:top3Data.refereeEpoch,
            matches:(top3Data.matches || []).map((match,index) => ({
                title:arenaFinalsMatchTitle(index),
                p1:match.p1 && {id:match.p1.id,name:match.p1.name},
                p2:match.p2 && {id:match.p2.id,name:match.p2.name},
                station:finalsRefereeStation(match), playing:match.refereePlaying, refereeUid:match.refereeUid,
                run:match.refereeRun, hasRecord:refereeMatchHasRecord(match, 'D'),
                ...matchProgress(match, 'D'), winnerId:match.winnerId
            }))
        } : null;
        return {server:true,expiresAt, finals, bracket:{
            rounds, roundNames:arenaRefereeEngine.roundNames(bracketData), stationCount:bracketData.stationCount, refereeEpoch:bracketData.refereeEpoch
        }};
    }

    function apply(data, request, authorized) {
        const result = applyArenaRefereeRequest(data, request, authorized);
        if (result.ok && request.stage !== 'D' && ['finish','correct'].includes(request.kind)) {
            const updated = arenaAutomaticFinals(bracketData, tournament.top3Data);
            if (updated !== tournament.top3Data) {
                tournament.top3Data = top3Data = updated;
                if (normalizePublicSettings(tournament.publicSettings).d) {
                    data.public ||= {};
                    data.public.top3Data = publicArenaFinals(updated);
                }
            }
        }
        return result;
    }

    return {apply,project,validRefereeIdentity};
}

function arenaFinalsStarted(finals) {
    return !!finals?.matches?.some(match =>
        match.refereePlaying || match.winnerId != null || match.s1 || match.s2 ||
        match.fault1 || match.fault2 || match.refereeScored);
}

function arenaAutomaticFinals(bracket, current) {
    if (!bracket?.automaticFinals || !bracket.refereeEpoch || ![3,4].includes(bracket.target) ||
        arenaFinalsStarted(current) || current?.automaticFinalsPaused === bracket.refereeEpoch) return current;
    const existing = current?.players || [];
    if (bracket.special25 && bracket.rounds?.length !== 5) {
        return current?.sourceBracketEpoch === bracket.refereeEpoch ? {players:[],matches:[]} : current;
    }
    const lastRound = bracket.rounds?.at(-1);
    if (!lastRound?.length) return current;
    const isBye = player => String(player?.id ?? '').startsWith('BYE_');
    const playable = lastRound.filter(match => !(isBye(match.p1) && isBye(match.p2)));
    const qualified = playable.map(match => match.winner);
    if (qualified.length !== bracket.target || qualified.some(player =>
        player?.id == null || player.id === 'TBD' || isBye(player)) ||
        new Set(qualified.map(player => player.id)).size !== bracket.target) {
        return current?.sourceBracketEpoch === bracket.refereeEpoch ? {players:[],matches:[]} : current;
    }
    const samePlayers = existing.length === qualified.length &&
        qualified.every(player => existing.some(previous => previous.id === player.id));
    if (samePlayers && current.matches?.length) return current;

    const players = [...qualified];
    const makeMatch = (p1,p2) => ({p1,p2,s1:0,s2:0,winnerId:null});
    let matches;
    if (players.length === 4) {
        // The draw epoch is random and keeps semifinal seeding stable across transaction retries.
        let seed = 2166136261;
        for (const char of bracket.refereeEpoch) seed = Math.imul(seed ^ char.charCodeAt(0),16777619);
        for (let i = players.length - 1; i > 0; i--) {
            seed = Math.imul(seed,1664525) + 1013904223 | 0;
            const j = (seed >>> 0) % (i + 1);
            [players[i],players[j]] = [players[j],players[i]];
        }
        matches = [makeMatch(players[0],players[1]),makeMatch(players[2],players[3]),
            makeMatch(null,null),makeMatch(null,null)];
    } else {
        matches = [makeMatch(players[0],players[1]),makeMatch(players[0],players[2]),makeMatch(players[1],players[2])];
    }
    return {format:players.length === 4 ? 'four_knockout' : 'three_round_robin',
        sourceBracketEpoch:bracket.refereeEpoch,players,matches};
}

function arenaThreeFinalsRanking(data) {
    const matches = data?.matches || [];
    const finished = match => match.winnerId != null &&
        [match.p1?.id,match.p2?.id].includes(match.winnerId);
    const complete = matches.length === 3 && matches.every(finished);
    const stats = (data?.players || []).map(player => {
        let wins = 0, losses = 0, points = 0;
        for (const match of matches) {
            const side = [match.p1?.id,match.p2?.id].indexOf(player.id);
            if (side < 0) continue;
            points += Number(side === 0 ? match.s1 : match.s2) || 0;
            if (finished(match)) {
                if (match.winnerId === player.id) wins++;
                else losses++;
            }
        }
        return {player,wins,losses,points};
    }).sort((a,b) => b.wins - a.wins || b.points - a.points);
    const signature = JSON.stringify(matches.map(m => [m.p1?.id,m.p2?.id,m.winnerId,m.s1 || 0,m.s2 || 0]));
    const groups = [];
    for (const row of stats) {
        const last = groups.at(-1);
        if (last?.rows[0].wins === row.wins && last.rows[0].points === row.points) last.rows.push(row);
        else groups.push({rows:[row]});
    }
    const confirmed = data?.tieBreaks?.signature === signature ? data.tieBreaks.groups : {};
    let place = 1;
    for (const group of groups) {
        group.place = place;
        const ids = group.rows.map(row => String(row.player.id));
        const order = confirmed?.[place];
        const validOrder = Array.isArray(order) && order.length === ids.length &&
            new Set(order).size === ids.length && order.every(id => ids.includes(id));
        if (validOrder) group.rows.sort((a,b) => order.indexOf(String(a.player.id)) - order.indexOf(String(b.player.id)));
        group.pending = complete && ids.length > 1 && !validOrder;
        place += ids.length;
    }
    return {complete,signature,groups};
}

arenaRefereeEngine.automaticFinals = arenaAutomaticFinals;
arenaRefereeEngine.threeFinalsRanking = arenaThreeFinalsRanking;
arenaRefereeEngine.finalsStarted = arenaFinalsStarted;

function arenaAdvanceRandomRounds(bracket) {
    const rounds = bracket.rounds;
    if (!rounds?.length) return;
    const bye = player => String(player?.id ?? '').startsWith('BYE_');
    const played = match => match.playing || match.score1 || match.score2 || match.fault1 || match.fault2 ||
        (!bye(match.p1) && !bye(match.p2) && match.winner);
    if (bracket.special25) return arenaAdvanceSpecial25(bracket, bye, played);
    const ids = players => JSON.stringify(players.map(player => String(player.id)).sort());
    const byes = new Set();
    for (let r = 0; r < rounds.length; r++) {
        const round = rounds[r];
        for (const match of round) {
            if (bye(match.p1) !== bye(match.p2)) {
                const player = bye(match.p1) ? match.p2 : match.p1;
                byes.add(String(player.id));
                match.winner = player;
            }
        }
        const next = rounds[r + 1];
        const winners = round.map(match => match.winner);
        if (winners.some(player => !player?.id || bye(player))) {
            if (next && !rounds.slice(r + 1).some(later => later.some(played))) rounds.splice(r + 1);
            return;
        }
        if (winners.length <= bracket.target) return;
        if (next && ids(next.flatMap(match => [match.p1,match.p2]).filter(player => !bye(player))) === ids(winners)) continue;
        if (next && rounds.slice(r + 1).some(later => later.some(played))) return;
        const matchCount = bracket.roundPairCounts?.[r + 1] ??
            Math.min(Math.floor(winners.length / 2), winners.length - bracket.target);
        const requiredByes = winners.length - matchCount * 2;
        const eligible = winners.filter(player => !byes.has(String(player.id)));
        if (eligible.length < requiredByes) return;
        const random = arenaSeededShuffle(winners,`${bracket.refereeEpoch}:${r + 1}:${ids(winners)}`);
        const byePlayers = random.filter(player => !byes.has(String(player.id))).slice(0,requiredByes);
        const playing = random.filter(player => !byePlayers.includes(player));
        const nextRound = [];
        for (let i = 0; i < playing.length; i += 2) {
            nextRound.push({p1:playing[i],p2:playing[i + 1],score1:0,score2:0,winner:null});
        }
        byePlayers.forEach((player,i) => nextRound.push({p1:player,
            p2:{id:`BYE_R${r + 1}_${i}`,name:'輪空 (BYE)'},score1:0,score2:0,winner:player}));
        rounds.splice(r + 1, rounds.length, arenaSeededShuffle(nextRound,`${bracket.refereeEpoch}:position:${r + 1}`));
    }
}

const arenaSpecial25Rounds = ['正賽第一輪', '復活賽第一輪', '復活賽第二輪', '正賽第二輪', '正賽第三輪'];

function arenaAdvanceSpecial25(bracket, bye, played) {
    const {rounds, refereeEpoch} = bracket;
    const opening = rounds[0];
    const isByeMatch = match => bye(match.p1) || bye(match.p2);
    for (const match of opening.filter(isByeMatch)) match.winner = bye(match.p1) ? match.p2 : match.p1;
    const winners = round => round.map(match => match.winner);
    const ids = players => JSON.stringify(players.map(player => String(player.id)).sort());
    function groupsFor(roundIndex) {
        if (roundIndex === 1) return [opening.filter(match => !isByeMatch(match)).map(match =>
            String(match.winner.id) === String(match.p1.id) ? match.p2 : match.p1)];
        if (roundIndex === 3) return [
            winners(opening.filter(match => !isByeMatch(match))),
            [...winners(opening.filter(isByeMatch)), ...winners(rounds[2])]
        ];
        if (roundIndex === 4) return [1, 2].map(group =>
            winners(rounds[3].filter(match => match.drawGroup === group)));
        return [winners(rounds[roundIndex - 1])];
    }
    for (let next = 1; next < arenaSpecial25Rounds.length; next++) {
        const existing = rounds[next];
        const hasResults = () => rounds.slice(next).some(round => round.some(played));
        if (winners(rounds[next - 1]).some(player => player?.id == null || bye(player))) {
            if (existing && !hasResults()) rounds.splice(next);
            return;
        }
        const groups = groupsFor(next);
        // Preserve third-round pairings already drawn under the previous format.
        if (next === 4 && existing?.every(match => match.drawGroup == null) &&
            ids(existing.flatMap(match => [match.p1,match.p2])) === ids(groups.flat())) continue;
        if (existing && groups.every((group, index) => ids(group) === ids(existing
            .filter(match => groups.length === 1 || match.drawGroup === index + 1)
            .flatMap(match => [match.p1,match.p2])))) continue;
        if (existing && hasResults()) return;
        const nextRound = groups.flatMap((group, index) => {
            const players = arenaSeededShuffle(group, [refereeEpoch,'special25',next,index,ids(group)].join(':'));
            const matches = [];
            for (let i = 0; i < players.length; i += 2) {
                const match = {p1:players[i],p2:players[i + 1],score1:0,score2:0,winner:null};
                if (groups.length > 1) match.drawGroup = index + 1;
                matches.push(match);
            }
            return matches;
        });
        rounds.splice(next, rounds.length, nextRound);
    }
}

arenaRefereeEngine.roundNames = bracket => bracket?.special25 ? arenaSpecial25Rounds : undefined;

function arenaSeededShuffle(items, seedText) {
    const result = [...items];
    let seed = 2166136261;
    for (const char of seedText) seed = Math.imul(seed ^ char.charCodeAt(0),16777619);
    for (let i = result.length - 1; i > 0; i--) {
        seed = Math.imul(seed,1664525) + 1013904223 | 0;
        const j = (seed >>> 0) % (i + 1);
        [result[i],result[j]] = [result[j],result[i]];
    }
    return result;
}

arenaRefereeEngine.advanceRandomRounds = arenaAdvanceRandomRounds;
if (typeof module !== 'undefined') module.exports = arenaRefereeEngine;
