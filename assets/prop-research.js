/* Player prop research from the site's published records. No odds or prediction API. */
(function () {
  'use strict';
  var core = window.GPPropResearch;
  var directory = window.GPPlayerDirectory;
  var shards = window.GPLogShards;
  if (!core || !directory || !shards) {
    var failure = document.getElementById('prop-status');
    if (failure) failure.textContent = 'The research tools could not load. Refresh this page to try again.';
    return;
  }

  function el(id) { return document.getElementById(id); }
  function esc(value) { return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function number(value) { return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('en-US', {maximumFractionDigits:1}) : '—'; }
  function date(value, withTime) {
    if (!value || !Number.isFinite(Date.parse(value))) return 'Unavailable';
    return new Date(value.length === 10 ? value + 'T12:00:00Z' : value).toLocaleString('en-US', withTime ? {month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZone:'America/New_York',timeZoneName:'short'} : {month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
  }
  function status(message, isError) {
    el('prop-status').textContent = message;
    el('prop-status').classList.toggle('prop-status-error', Boolean(isError));
  }
  var STORAGE = 'gridiron-pulse-prop-research-v1';
  var state = {players:[],selected:null,current:null,request:0,options:[],active:-1,defense:null};
  var form = el('prop-form');
  var search = el('prop-player-search');
  var list = el('prop-player-results');

  function closeSearch() {
    list.hidden = true;
    search.setAttribute('aria-expanded', 'false');
    search.removeAttribute('aria-activedescendant');
    state.active = -1;
  }
  function invalidate() {
    state.request += 1;
    state.current = null;
    el('prop-results').hidden = true;
    el('prop-empty').hidden = false;
    el('prop-share-status').textContent = '';
    form.removeAttribute('aria-busy');
  }
  function renderOptions() {
    var query = search.value.trim();
    if (!query) { state.options = []; closeSearch(); return; }
    state.options = state.players.filter(function (p) {
      return directory.matches({name:p.name,aliases:p.aliases,meta:p.team + ' ' + p.position}, query);
    }).sort(function (a,b) {
      return directory.rank(a,query) - directory.rank(b,query) || Number(Boolean(b.currentRoster)) - Number(Boolean(a.currentRoster)) || a.name.localeCompare(b.name);
    }).slice(0,8);
    list.replaceChildren();
    state.options.forEach(function (p,i) {
      var option = document.createElement(list.tagName === 'UL' ? 'li' : 'div');
      option.id = 'prop-option-' + i;
      option.className = 'prop-search-option';
      option.setAttribute('role','option');
      option.setAttribute('aria-selected','false');
      option.dataset.option = String(i);
      option.innerHTML = '<span class="prop-option-name">' + esc(p.name) + '</span><span class="prop-option-meta">' + esc(p.team) + ' · ' + esc(p.position) + '</span>';
      list.appendChild(option);
    });
    list.hidden = !state.options.length;
    search.setAttribute('aria-expanded',String(state.options.length > 0));
    search.removeAttribute('aria-activedescendant');
    state.active = -1;
    status(state.options.length ? 'Choose a player, then enter the line you want to research.' : 'No matching player with recorded offensive statistics. Try a full name or team.');
  }
  function setActive(index) {
    if (!state.options.length) return;
    state.active = (index + state.options.length) % state.options.length;
    Array.from(list.children).forEach(function (option,i) { option.setAttribute('aria-selected',String(i === state.active)); });
    var option = list.children[state.active];
    search.setAttribute('aria-activedescendant',option.id);
    option.scrollIntoView({block:'nearest'});
  }
  function choose(player, metric) {
    invalidate();
    state.selected = player;
    el('prop-player').value = player.id;
    search.value = player.name;
    search.setCustomValidity('');
    el('prop-metric').replaceChildren();
    core.getMetrics(player.position).forEach(function (item) {
      var option = document.createElement('option');
      option.value = item.key;
      option.textContent = item.label;
      el('prop-metric').appendChild(option);
    });
    var preferred = metric || {QB:'passingYards',RB:'rushingYards',WR:'receivingYards',TE:'receivingYards'}[player.position];
    if (preferred && Array.from(el('prop-metric').options).some(function (option) { return option.value === preferred; })) el('prop-metric').value = preferred;
    el('prop-metric').disabled = false;
    closeSearch();
    status(player.name + ' · ' + player.team + ' · ' + player.position + '. Enter your line to compare the recorded games.');
  }

  function readSaved() {
    try {
      var records = JSON.parse(localStorage.getItem(STORAGE) || '[]');
      return Array.isArray(records) ? records.filter(function (r) {
        return r && /^00-\d+$/.test(r.player) && Object.prototype.hasOwnProperty.call(core.metrics,r.metric) && core.parseLine(r.line) !== null && (r.window === 5 || r.window === 10);
      }).slice(0,8) : [];
    } catch (_) { return []; }
  }
  function savedKey(r) { return [r.player,r.metric,r.line,r.window].join(':'); }
  function renderSaved() {
    var saved = readSaved();
    el('prop-saved-list').replaceChildren();
    if (!saved.length) {
      var empty = document.createElement('li');
      empty.className = 'prop-saved-empty';
      empty.textContent = 'Save a player and line after checking them. Your research will be here when you return.';
      el('prop-saved-list').appendChild(empty);
      return;
    }
    saved.forEach(function (record) {
      var row = document.createElement('li');
      row.className = 'prop-saved-item';
      var open = document.createElement('button');
      open.type = 'button'; open.className = 'prop-saved-open';
      var player = state.players.find(function (p) { return p.id === record.player; });
      var name = player ? player.name : (record.name || 'Saved player');
      open.innerHTML = '<strong>' + esc(name) + '</strong><span>' + esc(core.metrics[record.metric].label) + ' · Your line ' + number(record.line) + ' · Last ' + record.window + '</span><small>Line saved ' + esc(date(record.savedAt)) + ' · Recheck before using</small>';
      open.addEventListener('click',function () { restore(record, 'saved'); });
      var remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'prop-saved-remove';
      remove.textContent = 'Remove'; remove.setAttribute('aria-label','Remove saved research for ' + name);
      remove.addEventListener('click',function () {
        try {
          localStorage.setItem(STORAGE,JSON.stringify(readSaved().filter(function (r) { return savedKey(r) !== savedKey(record); })));
          renderSaved();
          el('prop-share-status').textContent = 'Saved research removed from this browser.';
        } catch (_) { el('prop-share-status').textContent = 'This browser could not update saved research.'; }
      });
      row.append(open,remove);
      el('prop-saved-list').appendChild(row);
    });
  }
  async function loadDefense() {
    if (!state.defense) {
      state.defense = (async function () {
        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); },12000);
        try {
          var url = new URL('data/team-defense.json',document.baseURI);
          url.searchParams.set('research',String(Math.floor(Date.now()/900000)));
          var response = await fetch(url,{cache:'no-cache',signal:controller.signal});
          if (!response.ok) throw Error('Defense data unavailable');
          var data = await response.json();
          if (!data || data.ok !== true || data.schemaVersion !== 1 || !data.teams) throw Error('Invalid defense data');
          return data;
        } finally { clearTimeout(timer); }
      })().catch(function () { state.defense = null; return null; });
    }
    return state.defense;
  }

  function drawChart(analysis, metric) {
    var rows = analysis.rows.slice().reverse();
    if (!rows.length) { el('prop-chart').textContent = 'No recorded games match this season and team.'; return; }
    var values = rows.map(function (r) { return r.value; }).filter(function (v) { return typeof v === 'number' && Number.isFinite(v); });
    var min = Math.min.apply(Math,[0].concat(values));
    var max = Math.max.apply(Math,[1,analysis.line].concat(values));
    var low = min < 0 ? min - (max - min)*0.08 : 0;
    var high = max + (max-low)*0.18;
    var width = 960, height = 330, left = 62, right = 116, top = 34, bottom = 70;
    var plotHeight = height-top-bottom, plotWidth = width-left-right;
    function y(value) { return top+(high-value)/(high-low)*plotHeight; }
    var zero = y(0), slot = plotWidth/rows.length, barWidth = Math.min(66,slot*0.56);
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 330" role="img" aria-labelledby="prop-chart-title prop-chart-desc">' +
      '<title id="prop-chart-title">' + esc(metric.label) + ' compared with your line of ' + number(analysis.line) + '</title>' +
      '<desc id="prop-chart-desc">Oldest to newest recorded game. ' + analysis.counts.over + ' over, ' + analysis.counts.under + ' under, ' + analysis.counts.push + ' equal to the line, and ' + analysis.counts.missing + ' unavailable. The full values and dates are in the table below.</desc>';
    for (var i=0;i<=4;i++) {
      var tick = low+(high-low)*i/4, yy=y(tick);
      svg += '<line x1="'+left+'" x2="'+(width-right)+'" y1="'+yy+'" y2="'+yy+'" stroke="#ffffff" stroke-opacity="0.10"/><text x="'+(left-14)+'" y="'+(yy+5)+'" text-anchor="end" fill="#b6c6bd" font-size="14">'+number(tick)+'</text>';
    }
    svg += '<line x1="'+left+'" x2="'+(width-right)+'" y1="'+zero+'" y2="'+zero+'" stroke="#a7b8ad" stroke-opacity="0.5"/>';
    rows.forEach(function (row,i) {
      var x = left+slot*i+slot/2;
      var color = {over:'#c9ff32',under:'#78cde1',push:'#ff8c54',missing:'#829287'}[row.comparison] || '#829287';
      var label = 'Week '+row.week+' '+row.opponent+': '+(row.value === null ? 'stat unavailable' : number(row.value)+' '+metric.unit+', '+row.comparison+' the line');
      svg += '<g><title>'+esc(label)+'</title>';
      if (row.value === null) {
        svg += '<rect x="'+(x-barWidth/2)+'" y="'+(zero-20)+'" width="'+barWidth+'" height="20" rx="3" fill="none" stroke="'+color+'" stroke-dasharray="4 4"/>';
      } else {
        var valueY = y(row.value), barTop = Math.min(zero,valueY), barHeight=Math.max(2,Math.abs(zero-valueY));
        svg += '<rect x="'+(x-barWidth/2)+'" y="'+barTop+'" width="'+barWidth+'" height="'+barHeight+'" rx="3" fill="'+color+'"/>';
      }
      var labelY = row.value !== null && row.value < 0 ? y(row.value)+18 : (row.value === null ? zero-27 : y(row.value)-11);
      svg += '<text x="'+x+'" y="'+labelY+'" text-anchor="middle" fill="#f3f6f0" font-size="16" font-weight="700">'+number(row.value)+'</text>';
      svg += '<text x="'+x+'" y="'+(height-38)+'" text-anchor="middle" fill="#e0e9e1" font-size="15">'+esc((row.homeAway==='away'?'@ ':'vs ')+row.opponent)+'</text>';
      svg += '<text x="'+x+'" y="'+(height-16)+'" text-anchor="middle" fill="#a7b8ad" font-size="13">W'+esc(row.week)+'</text></g>';
    });
    var lineY = y(analysis.line);
    svg += '<line x1="'+left+'" x2="'+(width-right+12)+'" y1="'+lineY+'" y2="'+lineY+'" stroke="#ff8c42" stroke-width="2" stroke-dasharray="7 5"/>';
    svg += '<rect x="'+(width-right+13)+'" y="'+(lineY-22)+'" width="99" height="45" rx="6" fill="#102019"/><text x="'+(width-right+24)+'" y="'+(lineY-5)+'" fill="#ffba79" font-size="12">YOUR LINE</text><text x="'+(width-right+24)+'" y="'+(lineY+15)+'" fill="#ffba79" font-size="18" font-weight="700">'+number(analysis.line)+'</text></svg>';
    el('prop-chart').innerHTML = svg;
  }

  function renderWorkload(analysis) {
    var workload = analysis.workload;
    if (!workload) {
      el('prop-workload').innerHTML = '<p>Not enough comparable workload data.</p><p class="prop-context-note">This comparison needs six recorded games with the relevant attempts, carries or targets. Missing values are not replaced with zero.</p>';
      return;
    }
    var change = Math.abs(workload.delta) < 0.05 ? 'Unchanged' : (workload.delta > 0 ? '+' : '−') + number(Math.abs(workload.delta));
    el('prop-workload').innerHTML = '<p class="prop-context-value">'+number(workload.recentMean)+' <span>'+esc(workload.label.toLowerCase())+'/game</span></p><p>Latest '+workload.recentN+' recorded games, compared with '+number(workload.priorMean)+' in the previous '+workload.priorN+'.</p><p class="prop-context-meta">'+change+' per game</p><p class="prop-context-note">This six-game context uses the same season and team. Volume alone does not explain injuries, game plans or efficiency.</p>';
  }
  function renderMatchup(result, player, metric) {
    var container = el('prop-matchup');
    if (result && result.status === 'stale') {
      container.innerHTML = '<p>Defense context needs a data refresh.</p><p class="prop-context-note">Last generated '+esc(date(result.generatedAt,true))+'. Recent player results remain available above as a dated snapshot.</p>';
      return;
    }
    if (!result || !result.game) {
      container.innerHTML = '<p>Upcoming matchup context is unavailable.</p><p class="prop-context-note">The saved schedule must include a future, uncompleted game and current defense data. The player’s recent results remain available above.</p>';
      return;
    }
    var opponent = result.opponent;
    var heading = '<p><a href="team.html?team='+encodeURIComponent(opponent)+'">'+esc(player.team)+(result.home ? ' vs ' : ' at ')+esc(opponent)+'</a></p><p class="prop-context-meta">'+esc(date(result.date,true))+' · From the saved team schedule</p>';
    if (result.status !== 'available' || !result.last5) {
      container.innerHTML = heading+'<p>No comparable position-group '+esc(metric.label.toLowerCase())+' data in this feed.</p><p class="prop-context-note">No whole-team statistic has been substituted. This schedule does not confirm player availability.</p>';
      return;
    }
    container.innerHTML = heading+'<p class="prop-context-value">'+number(result.last5.value)+' <span>'+esc(metric.unit)+'/game</span></p><p>Allowed to <strong>all opposing '+esc(player.position)+'s combined</strong> over '+result.last5.n+' recorded team games.</p>'+(result.season ? '<p class="prop-context-meta">Season: '+number(result.season.value)+' across '+result.season.n+' team games.</p>' : '')+'<p class="prop-context-note">Position-group context, not this player’s projection. Data through '+esc(date(result.through))+'. The schedule does not establish player availability.</p>';
  }

  function renderResult(analysis, player, shard, defense) {
    var metric = core.metrics[analysis.metric];
    el('prop-player-heading').textContent = player.name+' · '+metric.label;
    el('prop-sample-label').textContent = shard.season+' regular season · '+player.team+' · '+analysis.recordedN+' of up to '+analysis.requestedWindow+' recent recorded games';
    el('prop-verdict').textContent = analysis.n ? 'Over your line of '+number(analysis.line)+' in '+analysis.counts.over+' of '+analysis.n+' recorded games with this stat.' : 'No usable '+metric.label.toLowerCase()+' records for this season and team.';
    el('prop-over').textContent = String(analysis.counts.over);
    el('prop-under').textContent = String(analysis.counts.under);
    el('prop-push').textContent = String(analysis.counts.push);
    el('prop-mean').textContent = number(analysis.mean);
    el('prop-median').textContent = number(analysis.median);
    drawChart(analysis,metric);
    el('prop-game-caption').textContent = 'Newest first · '+metric.label+' · Your line '+number(analysis.line)+'. '+analysis.counts.missing+' recorded rows have this stat unavailable.';
    el('prop-game-rows').innerHTML = analysis.rows.map(function (row) {
      var comparison = {over:'Over',under:'Under',push:'Equal / push',missing:'Unavailable'}[row.comparison];
      return '<tr><td>'+esc(date(row.date))+'<span class="prop-table-week">Week '+esc(row.week)+'</span></td><td>'+esc((row.homeAway==='away'?'@ ':'vs ')+row.opponent)+'</td><td>'+number(row.value)+'</td><td><span class="prop-result-'+row.comparison+'">'+comparison+'</span></td></tr>';
    }).join('');
    if (!analysis.rows.length) el('prop-game-rows').innerHTML = '<tr><td colspan="4">No published rows match the selected season and team.</td></tr>';
    renderWorkload(analysis);
    renderMatchup(core.matchup(defense,{team:player.team,position:player.position,metric:analysis.metric,season:shard.season,now:Date.now()}),player,metric);
    var generated = Date.parse(shard.generatedAt);
    var old = !Number.isFinite(generated) || generated > Date.now()+300000 || Date.now()-generated > 72*3600000;
    var note = 'Player data generated '+date(shard.generatedAt,true)+'. Latest included game: '+date(analysis.latestGameDate)+'. ';
    if (old) note += 'This feed needs a refresh; treat the displayed games as a saved snapshot. ';
    if (analysis.recordedN < analysis.requestedWindow) note += 'Only '+analysis.recordedN+' records match the current season and team in the available ten-record history. ';
    if (analysis.counts.missing) note += analysis.counts.missing+' missing stat value'+(analysis.counts.missing===1?' is':'s are')+' excluded from the comparison counts and averages. ';
    if (player.rosterStatus && player.rosterStatus !== 'ACT') note += 'Roster source status: '+player.rosterStatus+' (week '+(player.rosterWeek || 'unavailable')+'). ';
    note += 'Recorded games do not prove current availability. A missing game is not treated as a zero. Your line is manually entered.';
    el('prop-data-note').textContent = note;
    el('prop-empty').hidden = true;
    el('prop-results').hidden = false;
    document.title = player.name+' '+metric.label+' · Line '+number(analysis.line)+' | Gridiron Pulse';
  }

  function researchURL(settings) {
    var url = new URL(window.location.href);
    url.search = ''; url.hash = '';
    url.searchParams.set('player',settings.player);
    url.searchParams.set('metric',settings.metric);
    url.searchParams.set('line',String(settings.line));
    url.searchParams.set('window',String(settings.window));
    return url;
  }
  async function research(origin) {
    closeSearch();
    if (!state.selected || search.value !== state.selected.name) {
      search.setCustomValidity('Choose a player from the search results.');
      search.reportValidity();
      status('Choose a matching player from the search results first.',true);
      return;
    }
    var line = core.parseLine(el('prop-line').value);
    if (line === null) {
      status('Enter a line from 0 to 1,000, using a whole or half number, such as 75 or 75.5.',true);
      el('prop-line').focus(); return;
    }
    var metric = el('prop-metric').value;
    if (!core.getMetrics(state.selected.position).some(function (m) { return m.key === metric; })) {
      status('Choose a statistic available for this player’s position.',true); return;
    }
    var windowSize = Number(el('prop-window').value);
    if (windowSize !== 5 && windowSize !== 10) { status('Choose the last 5 or last 10 recorded games.',true); return; }
    invalidate();
    var request = ++state.request, player = state.selected;
    status('Loading '+player.name+'’s recorded games and matchup context…');
    form.setAttribute('aria-busy','true');
    try {
      var results = await Promise.all([shards.load(player),loadDefense()]);
      if (request !== state.request) return;
      var shard = results[0], defense = results[1];
      var logPlayer = shard && shard.byId && shard.byId.get(player.id);
      if (!shard || !Number.isInteger(shard.season) || !logPlayer) throw Error('No published game log is available for this player.');
      // Regular-season research rolls over in September. During the offseason,
      // the previous regular season remains the latest available reference.
      var today = new Date(), expectedSeason = today.getUTCFullYear() - (today.getUTCMonth() < 8 ? 1 : 0);
      if (shard.season !== expectedSeason) throw Error('The player feed is for a different season. Research is waiting for an updated player feed.');
      var analysis = core.analyze(logPlayer,{metric:metric,line:line,window:windowSize,season:shard.season,team:player.team,now:Date.now()});
      if (!analysis.ok) throw Error('The saved records could not be compared with these settings.');
      var settings = {player:player.id,metric:metric,line:line,window:windowSize};
      state.current = {settings:settings,analysis:analysis,player:player,shard:shard};
      renderResult(analysis,player,shard,defense);
      history.replaceState(null,'',researchURL(settings));
      status((origin === 'example' ? 'Demonstration line — replace it with the line you are researching. ' : origin === 'saved' ? 'Saved line restored — check whether your line has changed. ' : '')+'Showing published records, with '+analysis.n+' usable stat values.');
      if (origin !== 'link') el('prop-player-heading').focus({preventScroll:true});
      el('prop-results').scrollIntoView({block:'start',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
    } catch (error) {
      if (request !== state.request) return;
      state.current = null;
      el('prop-results').hidden = true;
      el('prop-empty').hidden = false;
      var known = ['No published game log is available for this player.','The player feed is for a different season. Research is waiting for an updated player feed.'];
      status(error && known.indexOf(error.message) !== -1 ? error.message : 'The saved game data could not load. Check your connection and try again.',true);
    } finally { if (request === state.request) form.removeAttribute('aria-busy'); }
  }
  function restore(settings, origin) {
    var player = state.players.find(function (p) { return p.id === settings.player; });
    if (!player) { status('That player is not available in the current research directory. Choose another player.',true); return; }
    if (!core.getMetrics(player.position).some(function (m) { return m.key === settings.metric; }) || core.parseLine(settings.line) === null || (Number(settings.window) !== 5 && Number(settings.window) !== 10)) {
      status('That research link has an unsupported statistic, line or game window. Enter the settings below.',true); return;
    }
    choose(player,settings.metric);
    el('prop-line').value = String(settings.line);
    el('prop-window').value = String(settings.window);
    research(origin);
  }

  search.addEventListener('input',function () {
    invalidate(); state.selected = null; el('prop-player').value = '';
    search.setCustomValidity(''); renderOptions();
  });
  search.addEventListener('focus',function () { if (!state.selected) renderOptions(); });
  search.addEventListener('keydown',function (event) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); if (list.hidden) renderOptions();
      if (!list.hidden) setActive(state.active < 0 ? (event.key === 'ArrowDown' ? 0 : state.options.length-1) : state.active+(event.key==='ArrowDown'?1:-1));
    } else if (event.key === 'Enter' && !list.hidden && state.options.length) {
      event.preventDefault(); choose(state.options[state.active < 0 ? 0 : state.active]);
      el('prop-metric').focus();
    } else if (event.key === 'Escape') closeSearch();
  });
  list.addEventListener('mousedown',function (event) { event.preventDefault(); });
  list.addEventListener('click',function (event) {
    var target = event.target.closest('[data-option]');
    if (target && state.options[Number(target.dataset.option)]) { choose(state.options[Number(target.dataset.option)]); el('prop-metric').focus(); }
  });
  document.addEventListener('click',function (event) { if (event.target !== search && !list.contains(event.target)) closeSearch(); });
  search.addEventListener('blur',function () { setTimeout(closeSearch,150); });
  ['prop-metric','prop-line','prop-window'].forEach(function (id) {
    el(id).addEventListener(id === 'prop-line' ? 'input' : 'change',function () { invalidate(); status('Settings changed. Check the line to update your research.'); });
  });
  form.addEventListener('submit',function (event) { event.preventDefault(); research('form'); });
  document.querySelectorAll('[data-example-player]').forEach(function (button) {
    button.addEventListener('click',function () { restore({player:button.dataset.examplePlayer,metric:button.dataset.exampleMetric,line:button.dataset.exampleLine,window:5},'example'); });
  });
  el('prop-share').addEventListener('click',async function () {
    if (!state.current) return;
    var url = researchURL(state.current.settings).href;
    try {
      await navigator.clipboard.writeText(url);
      el('prop-share-status').textContent = 'Research link copied. It restores your settings and loads the latest published records.';
    } catch (_) {
      el('prop-share-status').textContent = 'Copy this research link. It loads the latest published records: ';
      var input = document.createElement('input'); input.type = 'text'; input.readOnly = true; input.value = url;
      input.setAttribute('aria-label','Research link to copy');
      el('prop-share-status').appendChild(input); input.focus(); input.select();
    }
  });
  el('prop-save').addEventListener('click',function () {
    if (!state.current) return;
    var current = state.current;
    var record = Object.assign({},current.settings,{name:current.player.name,savedAt:new Date().toISOString()});
    var saved = readSaved().filter(function (r) { return savedKey(r) !== savedKey(record); });
    saved.unshift(record);
    try {
      localStorage.setItem(STORAGE,JSON.stringify(saved.slice(0,8)));
      renderSaved();
      el('prop-share-status').textContent = 'Research saved on this browser. Up to eight searches are kept. Recheck the entered line when you return.';
    } catch (_) { el('prop-share-status').textContent = 'This browser could not save research. You can copy the research link instead.'; }
  });

  async function init() {
    search.disabled = true;
    document.querySelectorAll('[data-example-player]').forEach(function (button) { button.disabled = true; });
    el('prop-metric').disabled = true;
    status('Loading the player directory…');
    var players = await directory.load();
    state.players = players.filter(function (p) { return /^00-\d+$/.test(p.id) && p.hasRecordedGames !== false && core.getMetrics(p.position).length > 0; });
    search.disabled = false;
    renderSaved();
    if (!state.players.length) { status('The player directory could not load. Refresh this page to try again.',true); return; }
    document.querySelectorAll('[data-example-player]').forEach(function (button) { button.disabled = false; });
    status('Search for a player, choose a stat, and enter your line. No account required.');
    var params = new URLSearchParams(location.search);
    if (params.has('player')) restore({player:params.get('player'),metric:params.get('metric'),line:params.get('line'),window:params.get('window') || 5},'link');
  }
  init();
})();
