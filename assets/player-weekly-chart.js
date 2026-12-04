/* A single grouped weekly plot. Input values come from the existing comparison model. */
(function(root){
  'use strict';
  function number(v){if(v==null||v===''||typeof v==='boolean')return null;var n=Number(v);return Number.isFinite(n)?n:null;}
  function esc(v){return String(v==null?'':v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function fmt(v){return number(v)===null?'Unavailable':Number(v).toLocaleString(undefined,{maximumFractionDigits:1});}
  function day(v){var d=new Date(String(v).length===10?v+'T12:00:00Z':v);return Number.isFinite(d.getTime())?d.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}):'Date unavailable';}
  function kickoffDay(v){
    if(/^\d{4}-\d{2}-\d{2}$/.test(String(v)))return day(v);
    var d=new Date(v);return Number.isFinite(d.getTime())?d.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric',timeZone:'America/New_York'}):'Date unavailable';
  }
  function axis(values){
    var ns=values.map(number).filter(function(v){return v!==null;});
    var min=Math.min.apply(null,[0].concat(ns)),max=Math.max.apply(null,[0].concat(ns));
    var raw=Math.max(1,max-min)/5,power=Math.pow(10,Math.floor(Math.log10(raw))),ratio=raw/power;
    var step=(ratio<=1?1:ratio<=2?2:ratio<=5?5:10)*power;
    var low=min<0?Math.floor(min*1.12/step)*step:0;
    var high=Math.max(step,Math.ceil(Math.max(0,max)*1.12/step)*step);
    return {low:low,high:high,step:step};
  }
  function render(rows,seasonValue,h2hValue,metricLabel,code,compatible,forecast){
    rows=Array.isArray(rows)?rows:[];
    var expected=forecast&&forecast.status==='ready'?number(forecast.center):null;
    var hasForecast=expected!==null;
    var forecastLow=hasForecast?number(forecast.low):null,forecastHigh=hasForecast?number(forecast.high):null;
    var hasRange=hasForecast&&forecastLow!==null&&forecastHigh!==null&&forecastLow<=expected&&expected<=forecastHigh;
    var futureOpponent=String(forecast&&forecast.opponent||code||'').trim();
    var futureWeek=forecast&&number(forecast.week),futureDate=forecast&&forecast.date?kickoffDay(forecast.date):'';
    var futureMatchup=(futureWeek!==null&&futureWeek>0?'Week '+futureWeek+' · ':'')+(futureOpponent?'vs '+futureOpponent:'Opponent unverified');
    var values=[seasonValue,h2hValue];rows.forEach(function(r){values.push(r.playerValue,r.defenseValue);});
    if(hasForecast){values.push(expected);if(hasRange)values.push(forecastLow,forecastHigh);}
    var slots=rows.length+(hasForecast?1:0);
    var domain=axis(values),W=Math.max(1100,slots*190+92),H=484,L=68,R=W-24,T=40,B=326;
    var pw=R-L,ph=B-T,pitch=pw/Math.max(1,slots),barWidth=Math.min(34,pitch/5),gap=10;
    function y(v){return B-(v-domain.low)/(domain.high-domain.low)*ph;}
    var zero=y(0),h2h=number(h2hValue);
    var grid='';
    for(var tick=domain.low;tick<=domain.high+domain.step/10;tick+=domain.step){
      var ty=y(tick);grid+='<line class="gc-wide-gridline" x1="'+L+'" x2="'+R+'" y1="'+ty+'" y2="'+ty+'"/>'+
        '<text class="gc-wide-tick" x="'+(L-12)+'" y="'+(ty+5)+'" text-anchor="end">'+esc(fmt(tick))+'</text>';
    }
    var series=[['player','Player actual'],['season','Season average'],['defense',(code?code+' ':'')+'allowed to position']];
    var allGroups=rows.map(function(row,i){
      var cx=L+pitch*(i+.5),week=Number.isFinite(Number(row.week))?'Week '+row.week:'Game '+(i+1);
      var p=row.playerGame,d=row.defenseGame;
      var pText=p?('Player '+(p.team||'')+' vs '+(p.opponent||'?')).trim():'Player: no recorded game';
      var dText=d?(code+' defense '+(d.home?'vs ':'@ ')+(d.opponent||'?')).trim():'Defense: no recorded game';
      var vals=[row.playerValue,seasonValue,row.defenseValue];
      var bars=series.map(function(s,k){
        var value=number(vals[k]),x=cx+(k-1)*(barWidth+gap)-barWidth/2;
        var pos=value===null?zero:y(value),top=Math.min(zero,pos),height=value===null?0:Math.abs(pos-zero);
        var valueY=value!==null&&value<0?pos+18:pos-9;
        var label=week+', '+s[1]+': '+(value===null?'Unavailable':fmt(value))+' '+metricLabel;
        return '<g class="gc-triple-level gc-wide-series gc-wide-'+s[0]+'" data-gc-level="'+s[0]+
          '" data-gc-week="'+esc(row.week)+'" data-value="'+(value===null?'':value)+'" tabindex="0" role="img" aria-label="'+esc(label)+'">'+
          '<title>'+esc(label)+'; '+esc(pText)+'; '+esc(dText)+'</title>'+
          (value===null?'<text class="gc-wide-missing" x="'+(x+barWidth/2)+'" y="'+(zero-10)+'" text-anchor="middle">&#8212;</text>':
            value===0?'<line class="gc-wide-zero-value" x1="'+x+'" x2="'+(x+barWidth)+'" y1="'+zero+'" y2="'+zero+'"/>':
              '<rect class="gc-wide-bar" x="'+x+'" y="'+top+'" width="'+barWidth+'" height="'+height+'" rx="2"/>')+
          (value===null?'':'<text class="gc-wide-value" x="'+(x+barWidth/2)+'" y="'+valueY+'" text-anchor="middle">'+esc(fmt(value))+'</text>')+'</g>';
      }).join('');
      return '<g class="gc-triple-week gc-wide-week" data-gc-week-group="'+esc(row.week)+'">'+bars+
        '<text class="gc-wide-week-name" x="'+cx+'" y="366" text-anchor="middle">'+esc(week)+'</text>'+
        '<text class="gc-wide-context" x="'+cx+'" y="392" text-anchor="middle">'+esc(pText)+'</text>'+
        '<text class="gc-wide-date" x="'+cx+'" y="409" text-anchor="middle">'+esc(p?day(p.date):'Unavailable, not zero')+'</text>'+
        '<text class="gc-wide-context" x="'+cx+'" y="437" text-anchor="middle">'+esc(dText)+'</text>'+
        '<text class="gc-wide-date" x="'+cx+'" y="454" text-anchor="middle">'+esc(d?day(d.date):'Unavailable, not zero')+'</text></g>';
    }).join('');
    var forecastGroup='',forecastSummary='',forecastStatus='';
    if(hasForecast){
      var fx=L+pitch*(rows.length+.5),forecastWidth=42,forecastY=y(expected),rangeX=fx+39;
      var forecastLabel='Upcoming '+futureMatchup+', expected '+fmt(expected)+' '+metricLabel+'; experimental estimate'+
        (hasRange?'; 80% model range '+fmt(forecastLow)+' to '+fmt(forecastHigh):'');
      forecastGroup='<g class="gc-wide-forecast" data-gc-forecast-value="'+expected+'"'+
        (hasRange?' data-gc-forecast-low="'+forecastLow+'" data-gc-forecast-high="'+forecastHigh+'"':'')+
        ' tabindex="0" role="img" aria-label="'+esc(forecastLabel)+'"><title>'+esc(forecastLabel)+'</title>'+
        '<rect class="gc-wide-forecast-panel" x="'+(L+pitch*rows.length+5)+'" y="'+(T-15)+'" width="'+(pitch-10)+'" height="'+(H-T-3)+'" rx="8"/>'+
        '<line class="gc-wide-forecast-divider" x1="'+(L+pitch*rows.length)+'" x2="'+(L+pitch*rows.length)+'" y1="'+(T-14)+'" y2="'+(H-13)+'"/>'+
        (expected===0?'<line class="gc-wide-forecast-zero" x1="'+(fx-forecastWidth/2)+'" x2="'+(fx+forecastWidth/2)+'" y1="'+zero+'" y2="'+zero+'"/>':
          '<rect class="gc-wide-forecast-bar" x="'+(fx-forecastWidth/2)+'" y="'+Math.min(zero,forecastY)+'" width="'+forecastWidth+'" height="'+Math.abs(zero-forecastY)+'" rx="2"/>')+
        (hasRange?'<g class="gc-wide-forecast-interval" aria-hidden="true"><line x1="'+rangeX+'" x2="'+rangeX+'" y1="'+y(forecastHigh)+'" y2="'+y(forecastLow)+'"/>'+
          '<line x1="'+(rangeX-9)+'" x2="'+(rangeX+9)+'" y1="'+y(forecastHigh)+'" y2="'+y(forecastHigh)+'"/>'+
          '<line x1="'+(rangeX-9)+'" x2="'+(rangeX+9)+'" y1="'+y(forecastLow)+'" y2="'+y(forecastLow)+'"/></g>':'')+
        '<text class="gc-wide-value gc-wide-forecast-number" x="'+fx+'" y="'+(expected<0?forecastY+20:forecastY-11)+'" text-anchor="middle">'+esc(fmt(expected))+'</text>'+
        '<text class="gc-wide-week-name" x="'+fx+'" y="366" text-anchor="middle">Upcoming</text>'+
        '<text class="gc-wide-context" x="'+fx+'" y="392" text-anchor="middle">'+esc(futureMatchup)+'</text>'+
        '<text class="gc-wide-date" x="'+fx+'" y="411" text-anchor="middle">'+esc(futureDate||'Date unverified')+'</text>'+
        '<text class="gc-wide-context" x="'+fx+'" y="438" text-anchor="middle">Expected yards</text>'+
        '<text class="gc-wide-date" x="'+fx+'" y="458" text-anchor="middle">'+esc(hasRange?'80% range '+fmt(forecastLow)+'–'+fmt(forecastHigh):'Experimental estimate')+'</text></g>';
      forecastSummary='<div class="gc-wide-forecast-summary" data-gc-forecast-status="ready"><span>Expected yards · '+esc(futureOpponent?'vs '+futureOpponent:'upcoming game')+'</span>'+
        '<strong data-gc-forecast-summary>'+esc(fmt(expected))+' <small>yd</small></strong><span class="gc-wide-forecast-kind">Experimental history model</span></div>';
    }else if(forecast){
      var unavailableText='Expected yards unavailable'+(forecast.reason?': '+String(forecast.reason).trim():' for the upcoming game');
      if(!/[.!?]$/.test(unavailableText))unavailableText+='.';
      forecastStatus='<p class="gc-wide-forecast-status" data-gc-forecast-status="'+(forecast.status==='loading'?'loading':'unavailable')+'" role="status">'+
        (forecast.status==='loading'?'Loading expected yards for the upcoming game…':esc(unavailableText))+'</p>';
    }
    var hasDefense=rows.some(function(r){return !!r.defenseGame;});
    var svg='<svg xmlns="http://www.w3.org/2000/svg" class="gc-wide-weekly-chart'+(hasForecast?' gc-wide-has-forecast':'')+'" viewBox="0 0 '+W+' '+H+'" role="group" aria-label="'+esc(metricLabel)+' by NFL week; three grouped bars on one shared axis'+(hasForecast?'; separate upcoming estimate':'')+'" data-axis-min="'+domain.low+'" data-axis-max="'+domain.high+'">'+
      '<title>Weekly player and opponent-defense comparison</title><desc>Blue is player actual, lime is season average, orange is full opposing-position allowance. A purple horizontal dashed line marks the available H2H average. Missing observations have no bar.'+
      (hasForecast?' The separate teal outlined bar is the upcoming game estimate'+(hasRange?', with an 80% model range':'')+'. It is not a completed-game result.':'')+'</desc>'+
      grid+'<line class="gc-wide-baseline" x1="'+L+'" x2="'+R+'" y1="'+zero+'" y2="'+zero+'"/>'+
      (h2h===null?'':'<line class="gc-wide-h2h-line" data-reference-value="'+h2h+'" x1="'+L+'" x2="'+R+'" y1="'+y(h2h)+'" y2="'+y(h2h)+'"><title>H2H average '+esc(fmt(h2h))+'</title></line>')+allGroups+forecastGroup+'</svg>';
    var table='<details class="gc-wide-data"><summary>View chart values as a table</summary><div class="gc-wide-table-scroll"><table><caption>'+esc(metricLabel)+' per NFL week</caption><thead><tr><th scope="col">Week</th><th scope="col">Player actual</th><th scope="col">Season average</th><th scope="col">Defense allowed</th>'+(hasForecast?'<th scope="col">Expected yards</th>':'')+'</tr></thead><tbody>'+
      rows.map(function(r){return '<tr><th scope="row">'+esc(r.week)+'</th><td>'+esc(fmt(r.playerValue))+'</td><td>'+esc(fmt(seasonValue))+'</td><td>'+esc(fmt(r.defenseValue))+'</td>'+(hasForecast?'<td>—</td>':'')+'</tr>';}).join('')+
      (hasForecast?'<tr class="gc-wide-forecast-row"><th scope="row">Upcoming · '+esc(futureMatchup)+(futureDate?'<br>'+esc(futureDate):'')+'</th><td>Not played</td><td>'+esc(fmt(seasonValue))+'</td><td>Not played</td><td>'+esc(fmt(expected))+' yd<br><small>Experimental'+(hasRange?' · 80% range '+esc(fmt(forecastLow))+'–'+esc(fmt(forecastHigh))+' yd':'')+'</small></td></tr>':'')+'</tbody></table></div></details>';
    return '<section class="gc-unified-graph gc-weekly-large" aria-label="Single weekly comparison chart">'+
      '<div class="gc-unified-head"><div><p class="gc-kicker">ONE CHART / WEEK BY WEEK</p><h4>'+esc(metricLabel)+'</h4><p>'+esc(hasDefense?'Upcoming opponent\'s last five completed games, aligned to the same NFL weeks.':'Latest available player games; opponent defense is unavailable.')+'</p></div>'+(forecastSummary||'<div class="gc-axis-range">One shared scale</div>')+'</div>'+
      '<div class="gc-triple-legend" aria-label="Chart legend"><span class="gc-legend-player">Player actual</span><span class="gc-legend-season">Season average</span><span class="gc-legend-defense">Defense allowed (whole position group)</span>'+
      (h2h===null?'<span>H2H unavailable</span>':'<span class="gc-legend-h2h">H2H average: <b data-gc-h2h-value="'+h2h+'">'+esc(fmt(h2h))+'</b></span>')+
      (hasForecast?'<span class="gc-legend-forecast">Upcoming estimate'+(hasRange?' + 80% range':'')+'</span>':'')+'</div>'+forecastStatus+
      '<p class="gc-wide-swipe">Swipe or scroll sideways to compare every week.</p>'+
      (rows.length||hasForecast?'<div class="gc-wide-chart-scroll" tabindex="0" role="region" aria-label="Weekly bar chart; scroll horizontally on small screens">'+svg+'</div>':'<p class="gc-visual-empty">No verified weekly records are available for this matchup.</p>')+
      '<p class="gc-unified-caption">Three side-by-side bars per week, all using the same scale. The season average is the latest published baseline, repeated for comparison. The dashed line is the available H2H average. Player and defense figures are from <strong>different games in the same NFL week</strong>; defense allowance covers <strong>the entire opposing position group</strong>, not one player. Missing values are unavailable, not zero.</p>'+
      (hasForecast?'<p class="gc-wide-forecast-note">The teal upcoming column uses the same experimental estimate shown below the chart'+(hasRange?'. Its whisker shows the 80% model range; outcomes can fall outside it':', on the same yardage scale')+'.</p>':'')+
      (!compatible?'<p class="gc-defense-disclosure">This position-specific defensive statistic is not available. Its bars stay blank; no different statistic has been substituted.</p>':'')+table+'</section>';
  }
  var api={render:render,axis:axis};root.GPWeeklyChart=api;
  if(typeof module==='object'&&module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
