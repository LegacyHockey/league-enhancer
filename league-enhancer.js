(function(){
  'use strict';

  // Older Safari (before 13.1) can't read optional chaining, so these helpers stand in for it.
  function txt(el) { return el && el.textContent ? el.textContent.trim() : ''; }
  function find(el, sel) { return el ? el.querySelector(sel) : null; }
  function hrefMatch(a, re) { return a && a.href ? a.href.match(re) : null; }
  
  const CACHE_DURATION = 24 * 60 * 60 * 1000; // 1 day (rosters change in-season)
  const CACHE_PREFIX = 'lhRoster_v2_';           // new key: ignores old caches that saved empty rosters
  let isEnhancing = false;

  // Browser storage can be full or blocked (Safari especially); never let that stop the tables.
  function cacheRead(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const c = JSON.parse(raw);
      if (!c || !c.data || Date.now() - c.timestamp >= CACHE_DURATION) return null;
      if (Object.keys(c.data).length === 0) return null; // an empty roster is a failed lookup, not data
      return c.data;
    } catch (e) { return null; }
  }
  function cacheWrite(key, data) {
    if (!data || Object.keys(data).length === 0) return; // never remember a failed/empty lookup
    try {
      localStorage.setItem(key, JSON.stringify({ data: data, timestamp: Date.now() }));
    } catch (e) {
      console.warn('Stats Enhancer: could not cache team data:', e.message);
    }
  }

  // Clear out old entries this site's scripts left behind, so storage never fills up.
  function pruneStorage() {
    try {
      const now = Date.now();
      const drop = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (/^team_\d+_\d+$/.test(k) || /^team_roster_\d+_\d+$/.test(k)) { drop.push(k); continue; } // old formats
        if (k.indexOf(CACHE_PREFIX) === 0 || k.indexOf('lhTeamRoster_v2_') === 0) {
          try { const v = JSON.parse(localStorage.getItem(k)); if (!v || now - v.timestamp > 2 * CACHE_DURATION) drop.push(k); } catch (e) { drop.push(k); }
        } else if (k.indexOf('lhStream:') === 0) {
          try { const v = JSON.parse(localStorage.getItem(k)); if (!v || now - v.t > 2 * 24 * 3600000) drop.push(k); } catch (e) { drop.push(k); }
        }
      }
      drop.forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
      if (drop.length) console.log('Stats Enhancer: cleared ' + drop.length + ' old saved entries');
    } catch (e) {}
  }
  pruneStorage();

  // Season id: from the address, or (when the address has no ?subseason=) the one the page links to most.
  function currentSeason() {
    const m = location.href.match(/subseason=(\d+)/);
    if (m) return m[1];
    const counts = {};
    document.querySelectorAll('a[href*="subseason="]').forEach(a => {
      const x = (a.getAttribute('href') || '').match(/subseason=(\d+)/);
      if (x) counts[x[1]] = (counts[x[1]] || 0) + 1;
    });
    let best = null;
    Object.keys(counts).forEach(k => { if (!best || counts[k] > counts[best]) best = k; });
    return best;
  }
  let lastEnhancedUrl = '';
  
  // Detect if on mobile
  const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
  
  async function enhanceLeagueStats() {
    if (!location.href.includes('league_instance')) return;
    if (isEnhancing) return;
    
    const currentUrl = location.href;
    
    isEnhancing = true;
    console.log('Stats Enhancer: Starting enhancement (Mobile: ' + isMobile + ')');
    
    console.log('Waiting for tables to load...');
    await waitForTables();
    console.log('Tables loaded');
    
    const season = currentSeason();
    if (!season) {
      console.log('Stats Enhancer: no season id found on this page');
      isEnhancing = false;
      return;
    }
    
    // Find all tables that need enhancement
    const allTables = [];
    document.querySelectorAll('table').forEach(table => {
      const headers = Array.from(table.querySelectorAll('thead th')).map(h => h.textContent.trim());
      if (headers.includes('#') && headers.includes('Name') && headers.includes('Team')) {
        allTables.push(table);
      }
    });
    
    if (allTables.length === 0) {
      console.log('No tables found');
      isEnhancing = false;
      return;
    }
    
    // Filter to only tables that haven't been enhanced yet
    const tables = allTables.filter(table => {
      return !table.hasAttribute('data-enhanced');
    });
    
    if (tables.length === 0) {
      console.log('All tables already enhanced, skipping');
      isEnhancing = false;
      lastEnhancedUrl = currentUrl;
      return;
    }
    
    console.log(`Found ${tables.length} new tables to enhance`);
    
    // Filter out-of-state teams only from stats tables
    tables.forEach(table => filterOutOfStateTeams(table));
    
    // OPTIMIZATION: Replace team names first (doesn't require any fetching)
    tables.forEach(table => {
      replaceTeamNames(table);
    });
    
    // Collect all unique team IDs from visible players in NEW tables only
    const teamIds = new Set();
    tables.forEach(table => {
      table.querySelectorAll('tbody tr').forEach(row => {
        if (row.style.display === 'none') return; // Skip hidden out-of-state rows
        
        const teamCell = Array.from(row.querySelectorAll('td')).find(cell => 
          cell.querySelector('a[href*="/page/show/"]')
        );
        
        if (teamCell) {
          const teamLink = teamCell.querySelector('a[href*="/page/show/"]');
          const teamIdMatch = hrefMatch(teamLink, /page\/show\/(\d+)/);
          if (teamIdMatch) {
            teamIds.add(teamIdMatch[1]);
          }
        }
      });
    });
    
    console.log(`Found ${teamIds.size} unique teams on this page`);
    
    if (teamIds.size === 0) {
      console.log('No teams found');
      tables.forEach(table => {
        table.setAttribute('data-enhanced', 'true');
      });
      isEnhancing = false;
      return;
    }
    
    // Check how many teams are already cached
    let cachedTeamCount = 0;
    for (const teamId of teamIds) {
      if (cacheRead(CACHE_PREFIX + teamId + '_' + season)) cachedTeamCount++;
    }
    
    const needsToFetch = cachedTeamCount < teamIds.size;
    console.log(`${cachedTeamCount}/${teamIds.size} teams cached, ${needsToFetch ? 'will fetch new data' : 'all cached'}`);
    
    // Only show loading indicator if we need to fetch new data
    if (needsToFetch) {
      showLoadingIndicator(`Loading data for ${teamIds.size - cachedTeamCount} teams...`);
    }
    
    // Fetch roster data for only these teams
    const playerData = {};
    let loadedCount = 0;
    let failedCount = 0;
    let fetchedCount = 0;
    
    // Load up to 6 rosters at a time (one at a time took 1-2 minutes on a cold cache)
    const queue = Array.from(teamIds);
    const toFetch = teamIds.size - cachedTeamCount;
    async function worker() {
      while (queue.length) {
        const teamId = queue.shift();
        try {
          const cacheKey = CACHE_PREFIX + teamId + '_' + season;
          let teamRoster = cacheRead(cacheKey);

          // Fetch if not cached
          if (!teamRoster) {
            teamRoster = await fetchTeamRoster(teamId, season);
            fetchedCount++;

            // Cache it (only if the roster actually had players)
            cacheWrite(cacheKey, teamRoster);

            if (needsToFetch) {
              showLoadingIndicator(`Loading data... ${fetchedCount}/${toFetch} teams`);
            }
          }

          Object.assign(playerData, teamRoster);
          loadedCount++;
        } catch (error) {
          console.error(`Failed to fetch team ${teamId}:`, error.message);
          failedCount++;
        }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
    
    if (needsToFetch) {
      hideLoadingIndicator();
    }
    
    console.log(`Loaded ${loadedCount} teams (${cachedTeamCount} cached, ${fetchedCount} fetched), failed ${failedCount}, total ${Object.keys(playerData).length} players`);
    
    // Even if some teams failed, enhance with what we have
    if (Object.keys(playerData).length > 0) {
      tables.forEach(table => {
        addPositionAndGrade(table, playerData);
        // Mark this table as enhanced
        table.setAttribute('data-enhanced', 'true');
      });
      console.log(`Enhanced ${tables.length} tables`);
    } else {
      console.log('No player data available to enhance tables');
      if (needsToFetch) {
        showErrorMessage('Could not load any team data');
      }
      tables.forEach(table => {
        table.setAttribute('data-enhanced', 'true');
      });
    }
    
    lastEnhancedUrl = currentUrl;
    isEnhancing = false;
  }
  
  function filterOutOfStateTeams(table) {
    let hiddenCount = 0;
    table.querySelectorAll('tbody tr').forEach(row => {
      const cells = row.querySelectorAll('td');
      if (cells.length === 0) return;
      
      let shouldHide = false;
      cells.forEach(cell => {
        const teamLink = cell.querySelector('a[href*="/page/show/"]');
        if (teamLink) {
          const teamName = teamLink.textContent.trim();
          const fullTeamName = teamLink.getAttribute('title') || '';
          
          const outOfStateIndicators = [
            '(Wis.)', '(N.D.)', '(Ontario)', 
            'Wisconsin', 'North Dakota', 'Canada'
          ];
          
          const isOutOfState = outOfStateIndicators.some(indicator => 
            teamName.includes(indicator) || fullTeamName.includes(indicator)
          );
          
          if (isOutOfState) {
            shouldHide = true;
          }
        }
      });
      
      if (shouldHide) {
        row.style.display = 'none';
        hiddenCount++;
      }
    });
    if (hiddenCount > 0) {
      console.log(`Filtered out ${hiddenCount} out-of-state team rows from stats table`);
    }
  }
  
  // NEW: Separate function to just replace team names (fast, no fetching needed)
  function replaceTeamNames(table) {
    const headerRow = table.querySelector('thead tr');
    const bodyRows = table.querySelectorAll('tbody tr');
    
    if (!headerRow || bodyRows.length === 0) return;
    
    const headers = headerRow.querySelectorAll('th');
    let teamIndex = -1;
    
    headers.forEach((header, index) => {
      if (header.textContent.trim() === 'Team') {
        teamIndex = index;
      }
    });
    
    if (teamIndex === -1) return;
    
    // Add a style tag for team cells if not already added
    if (!document.getElementById('team-cell-overflow-style')) {
      const style = document.createElement('style');
      style.id = 'team-cell-overflow-style';
      style.textContent = `
        .team-cell-overflow {
          max-width: ${isMobile ? '110px' : '180px'} !important;
          overflow: hidden !important;
          text-overflow: ellipsis !important;
          white-space: nowrap !important;
          padding-left: 8px !important;
          padding-right: 8px !important;
        }
        .team-link-overflow {
          display: block !important;
          overflow: hidden !important;
          text-overflow: ellipsis !important;
          white-space: nowrap !important;
          max-width: 100% !important;
        }
      `;
      document.head.appendChild(style);
    }
    
    let teamNamesReplaced = 0;
    
    bodyRows.forEach(row => {
      const cells = row.querySelectorAll('td');
      if (cells.length === 0) return;
      
      const teamCell = cells[teamIndex];
      const teamLink = find(teamCell, 'a');
      
      if (teamLink) {
        const fullTeamName = teamLink.getAttribute('title');
        
        if (fullTeamName) {
          // Check if it's already been replaced (not an abbreviation)
          const currentText = teamLink.textContent.trim();
          if (currentText.length <= 10) {
            // Use the full team name from the title
            teamLink.textContent = fullTeamName;
            
            // Add classes for overflow handling
            teamCell.classList.add('team-cell-overflow');
            teamLink.classList.add('team-link-overflow');
            
            teamNamesReplaced++;
          }
        }
      }
    });
    
    console.log(`Replaced ${teamNamesReplaced} team names`);
  }
  
  async function waitForTables() {
    let attempts = 0;
    const maxAttempts = 40;
    
    while (attempts < maxAttempts) {
      const tables = document.querySelectorAll('table');
      let hasPlayerLinks = false;
      let linkCount = 0;
      
      tables.forEach(table => {
        const rows = table.querySelectorAll('tbody tr');
        rows.forEach(row => {
          const nameCell = row.querySelector('td a[href*="roster_players"]');
          if (nameCell) {
            hasPlayerLinks = true;
            linkCount++;
          }
        });
      });
      
      if (hasPlayerLinks && linkCount >= 10) {
        console.log(`Found ${linkCount} player links, waiting 200ms more...`);
        await new Promise(resolve => setTimeout(resolve, 200));
        return;
      }
      
      await new Promise(resolve => setTimeout(resolve, 150));
      attempts++;
    }
    console.log('Timed out waiting for tables');
  }
  
  function showLoadingIndicator(message) {
    let indicator = document.getElementById('roster-loading-indicator');
    
    if (!indicator) {
      indicator = document.createElement('div');
      indicator.id = 'roster-loading-indicator';
      indicator.style.cssText = `
        position: fixed;
        top: 20px;
        ${isMobile ? 'left: 50%; transform: translateX(-50%);' : 'right: 20px;'}
        background: #2c3e50;
        color: white;
        padding: ${isMobile ? '12px 20px' : '15px 25px'};
        border-radius: 6px;
        font-size: ${isMobile ? '13px' : '14px'};
        font-weight: 600;
        box-shadow: 0 4px 12px rgba(0,0,0,0.3);
        z-index: 99999;
        max-width: ${isMobile ? '90%' : '300px'};
      `;
      
      const style = document.createElement('style');
      style.textContent = `
        @keyframes spin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
      `;
      document.head.appendChild(style);
      document.body.appendChild(indicator);
    }
    
    const showSpinner = !message.includes('⚠️') && !message.includes('Could not');
    indicator.innerHTML = `
      <div style="display: flex; align-items: center; gap: 10px;">
        ${showSpinner ? '<div style="width: 18px; height: 18px; border: 3px solid #f3f3f3; border-top: 3px solid #3498db; border-radius: 50%; animation: spin 1s linear infinite; flex-shrink: 0;"></div>' : ''}
        <span style="font-size: ${isMobile ? '12px' : '14px'};">${message}</span>
      </div>
    `;
  }
  
  function showErrorMessage(message) {
    showLoadingIndicator('⚠️ ' + message);
    setTimeout(hideLoadingIndicator, 5000);
  }
  
  function hideLoadingIndicator() {
    const indicator = document.getElementById('roster-loading-indicator');
    if (indicator) {
      indicator.style.transition = 'opacity 0.3s';
      indicator.style.opacity = '0';
      setTimeout(() => indicator.remove(), 300);
    }
  }
  
  async function fetchTeamRoster(teamId, season) {
    // Relative address: works on legacy.hockey with or without www.
    const url = `/roster/show/${teamId}?subseason=${season}`;
    
    // AbortController (request time limit) only exists in Safari 12.1+; skip the limit on older browsers
    const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const timeout = controller ? setTimeout(() => controller.abort(), 10000) : null;
    
    try {
      const opts = { credentials: 'same-origin' };
      if (controller) opts.signal = controller.signal;
      const response = await fetch(url, opts);
      clearTimeout(timeout);
      
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      
      const html = await response.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const playerMap = {};
      
      doc.querySelectorAll('table tbody tr').forEach(row => {
        const cells = row.querySelectorAll('td');
        if (cells.length >= 5) {
          const number = txt(cells[0]);
          const nameLink = find(cells[2], 'a');
          const playerIdMatch = hrefMatch(nameLink, /roster_players\/(\d+)/);
          const position = txt(cells[3]);
          const grade = txt(cells[4]);
          
          if (playerIdMatch && number !== 'MGR') {
            playerMap[playerIdMatch[1]] = {
              number: number,
              position: position || '',
              grade: grade || ''
            };
          }
        }
      });
      
      if (Object.keys(playerMap).length === 0) {
        // Got a page back but no roster table in it (bot check, error page, roster not loaded yet)
        throw new Error('No roster rows in response');
      }
      return playerMap;
    } catch (error) {
      clearTimeout(timeout);
      if (error.name === 'AbortError') {
        throw new Error('Request timeout');
      }
      throw error;
    }
  }
  
  // RENAMED: This now only adds position and grade columns
  function addPositionAndGrade(table, playerData) {
    const headerRow = table.querySelector('thead tr');
    const bodyRows = table.querySelectorAll('tbody tr');
    
    if (!headerRow || bodyRows.length === 0) return;
    
    const headers = headerRow.querySelectorAll('th');
    let nameIndex = -1;
    
    headers.forEach((header, index) => {
      const headerText = header.textContent.trim();
      if (headerText === 'Name') {
        nameIndex = index;
      }
    });
    
    if (nameIndex === -1) return;
    
    const headerTexts = Array.from(headers).map(h => h.textContent.trim());
    if (headerTexts.includes('Pos') || headerTexts.includes('Grade')) {
      console.log('Table already has position/grade columns, skipping');
      return;
    }
    
    const sampleHeader = headers[0];
    const isGoalieTable = headerTexts.includes('GAA') && headerTexts.includes('SV %');
    console.log(`Adding position/grade columns to ${isGoalieTable ? 'Goalie' : 'Skater'} table`);
    
    if (!isGoalieTable) {
      const posHeader = document.createElement('th');
      posHeader.textContent = 'Pos';
      posHeader.className = sampleHeader.className;
      posHeader.style.cssText = 'text-align: center; font-weight: bold; cursor: pointer;';
      posHeader.title = 'Sort by Position (sorts current page only)';
      posHeader.onclick = () => sortTable(table, nameIndex + 1);
      headers[nameIndex].after(posHeader);
    }
    
    const gradeHeader = document.createElement('th');
    gradeHeader.textContent = 'Grade';
    gradeHeader.className = sampleHeader.className;
    gradeHeader.style.cssText = 'text-align: center; font-weight: bold; cursor: pointer;';
    gradeHeader.title = 'Sort by Grade (sorts current page only)';
    const gradeColumnIndex = isGoalieTable ? nameIndex + 1 : nameIndex + 2;
    gradeHeader.onclick = () => sortTable(table, gradeColumnIndex);
    
    if (isGoalieTable) {
      headers[nameIndex].after(gradeHeader);
    } else {
      const posHeader = headers[nameIndex].nextElementSibling;
      posHeader.after(gradeHeader);
    }
    
    let matchedCount = 0;
    
    bodyRows.forEach(row => {
      const cells = row.querySelectorAll('td');
      if (cells.length === 0) return;
      
      const nameCell = cells[nameIndex];
      const playerLink = find(nameCell, 'a');
      const playerIdMatch = hrefMatch(playerLink, /roster_players\/(\d+)/);
      
      let position = '';
      let grade = '';
      
      if (playerIdMatch) {
        const playerId = playerIdMatch[1];
        const info = playerData[playerId];
        if (info) {
          position = info.position;
          grade = info.grade;
          matchedCount++;
        }
      }
      
      if (!isGoalieTable) {
        const posCell = document.createElement('td');
        posCell.textContent = position;
        posCell.className = cells[0].className;
        posCell.style.cssText = 'text-align: center; font-weight: 600;';
        cells[nameIndex].after(posCell);
      }
      
      const gradeCell = document.createElement('td');
      gradeCell.textContent = grade;
      gradeCell.className = cells[0].className;
      gradeCell.style.textAlign = 'center';
      
      if (isGoalieTable) {
        cells[nameIndex].after(gradeCell);
      } else {
        const posCell = cells[nameIndex].nextElementSibling;
        posCell.after(gradeCell);
      }
    });
    
    console.log(`Added position/grade to ${matchedCount}/${bodyRows.length} players`);
  }
  
  function sortTable(table, columnIndex) {
    const tbody = table.querySelector('tbody');
    const rows = Array.from(tbody.querySelectorAll('tr'));
    
    const currentDir = table.dataset[`sort${columnIndex}`];
    const direction = currentDir === 'asc' ? 'desc' : 'asc';
    table.dataset[`sort${columnIndex}`] = direction;
    
    rows.sort((a, b) => {
      const aVal = txt(a.querySelectorAll('td')[columnIndex]);
      const bVal = txt(b.querySelectorAll('td')[columnIndex]);
      
      if (direction === 'asc') {
        return aVal.localeCompare(bVal);
      } else {
        return bVal.localeCompare(aVal);
      }
    });
    
    rows.forEach(row => tbody.appendChild(row));
  }
  
  function init() {
    setTimeout(enhanceLeagueStats, 300);
  }
  
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
  
  const observer = new MutationObserver((mutations) => {
    let shouldEnhance = false;
    mutations.forEach(mutation => {
      mutation.addedNodes.forEach(node => {
        if (node.nodeType === 1) {
          if (node.tagName === 'TABLE' || node.querySelector('table')) {
            shouldEnhance = true;
          }
        }
      });
    });
    
    if (shouldEnhance && !isEnhancing) {
      lastEnhancedUrl = '';
      setTimeout(enhanceLeagueStats, 500);
    }
  });
  
  observer.observe(document.body, {
    childList: true,
    subtree: true
  });
  
})();

/* ===== Stream column for schedule tables ===== */
/*
 * Legacy.Hockey — "Stream" column for SportsEngine schedule tables
 *
 * Adds a Stream column to every schedule table on the page (team schedules
 * and the overall schedule). For each game row it opens that game's detail
 * page (/game/show/<id>) in the background, looks for a video stream link,
 * and shows a "Watch" link if one is found.
 *
 * - Only checks rows as they scroll into view, a few at a time.
 * - Caches results in the visitor's browser so repeat visits are instant.
 * - Re-runs automatically if SportsEngine swaps the table (e.g. subseason tabs).
 */
(function () {
  'use strict';

  var CONFIG = {
    headerLabel: 'Stream',
    insertAfterHeader: 'Location',   // new column goes right after this one; falls back to last column
    linkLabel: '\u25B6 Watch',

    // Once we know exactly how SportsEngine marks the stream on a game page,
    // put that CSS selector here (e.g. '.game-video a') and it will be used instead
    // of the host/keyword detection below.
    streamSelector: '',

    // Optional: CSS selector for the main content area of a game detail page.
    // Limits the search so site-wide header/footer links never count.
    gameContentSelector: '',

    // Links (or embedded players) pointing at these sites count as a stream.
    streamHosts: [
      'nfhsnetwork.com', 'hockeytv.com', 'livebarn.com', 'sportsengineplay.com',
      'youtube.com', 'youtu.be', 'vimeo.com', 'twitch.tv', 'boxcast.tv', 'boxcast.com', 'mnhockey.tv', 'staylive.tv', 'isd623.org'
    ],

    // Fallback: an off-site link whose text contains one of these also counts.
    linkTextKeywords: ['watch live', 'live stream', 'livestream', 'stream', 'broadcast'],

    positiveCacheHours: 24,  // remember "has a stream" this long
    negativeCacheHours: 0.15,   // re-check "no stream" games every ~9 min (streams often get added on game day)
    maxConcurrent: 8
  };

  var GAME_LINK = /\/game\/show\/(\d+)/;
  var CACHE_PREFIX = 'lhStream:';
  var EXCLUDE = 'header, footer, nav, [id*="header"], [id*="Header"], [id*="footer"], [id*="Footer"], [class*="social"], [class*="footer"], [class*="Footer"]';
  var queue = [];
  var active = 0;

  /* ---------- cache ---------- */
  function cacheGet(id) {
    try {
      var raw = localStorage.getItem(CACHE_PREFIX + id);
      if (!raw) return undefined;
      var e = JSON.parse(raw);
      var ttl = (e.url ? CONFIG.positiveCacheHours : CONFIG.negativeCacheHours) * 3600000;
      return (Date.now() - e.t > ttl) ? undefined : e.url;
    } catch (err) { return undefined; }
  }
  function cacheSet(id, url) {
    try { localStorage.setItem(CACHE_PREFIX + id, JSON.stringify({ url: url || null, t: Date.now() })); } catch (err) {}
  }

  /* ---------- stream detection ---------- */
  function resolve(href, base) {
    try { return new URL(href, base); } catch (err) { return null; }
  }
  function isStreamHost(u) {
    if (!u) return false;
    var h = u.hostname.replace(/^www\./, '');
    return CONFIG.streamHosts.some(function (s) { return h === s || h.slice(-(s.length + 1)) === '.' + s; });
  }
  function usable(el) { return !el.closest(EXCLUDE); }

  function findStreamUrl(doc, base) {
    var baseHost = resolve(base).hostname;

    if (CONFIG.streamSelector) {
      var el = doc.querySelector(CONFIG.streamSelector);
      if (!el) return null;
      var a = el.matches('a[href]') ? el : el.querySelector('a[href]');
      var f = el.matches('iframe[src]') ? el : el.querySelector('iframe[src]');
      var target = a ? a.getAttribute('href') : (f ? f.getAttribute('src') : null);
      var u = target && resolve(target, base);
      return base; // stream marked but no link: send viewers to the game page
    }

    var root = (CONFIG.gameContentSelector && doc.querySelector(CONFIG.gameContentSelector)) || doc.body;
    if (!root) return null;

    var links = Array.prototype.filter.call(root.querySelectorAll('a[href]'), usable);
    for (var i = 0; i < links.length; i++) {
      var lu = resolve(links[i].getAttribute('href'), base);
      if (isStreamHost(lu)) return base;
    }
    var frames = Array.prototype.filter.call(root.querySelectorAll('iframe[src]'), usable);
    for (var j = 0; j < frames.length; j++) {
      var fu = resolve(frames[j].getAttribute('src'), base);
      if (isStreamHost(fu)) return base; // embedded player: link to the game page itself
    }
    for (var k = 0; k < links.length; k++) {
      var text = links[k].textContent.toLowerCase();
      var ku = resolve(links[k].getAttribute('href'), base);
      if (ku && ku.hostname !== baseHost &&
          CONFIG.linkTextKeywords.some(function (w) { return text.indexOf(w) !== -1; })) {
        return base;
      }
    }
    return null;
  }

  /* ---------- rendering ---------- */
  function render(td, url) {
    td.textContent = '';
    if (!url) return;
    var a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener';
    a.className = 'lh-stream-link';
    a.textContent = CONFIG.linkLabel;
    a.setAttribute('aria-label', 'Watch stream of this game');
    td.appendChild(a);
  }

  /* ---------- fetch queue ---------- */
  function check(td) {
    var id = td.dataset.gameId;
    var gameUrl = td.dataset.gameUrl;
    return fetch(gameUrl, { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.text() : Promise.reject(r.status); })
      .then(function (html) {
        var doc = new DOMParser().parseFromString(html, 'text/html');
        var url = findStreamUrl(doc, gameUrl);
        cacheSet(id, url);
        render(td, url);
      })
      .catch(function () { td.textContent = ''; });
  }
  function pump() {
    while (active < CONFIG.maxConcurrent && queue.length) {
      var td = queue.shift();
      active++;
      check(td).then(function () { active--; pump(); });
    }
  }
  function enqueue(td) {
    td.textContent = '\u2026';
    queue.push(td);
    pump();
  }
  var io = ('IntersectionObserver' in window)
    ? new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          if (e.isIntersecting) { io.unobserve(e.target); enqueue(e.target); }
        });
      }, { rootMargin: '100px' })
    : null;

  /* ---------- table handling ---------- */
  function processTable(table) {
    if (table.dataset.lhStream) return;
    if (!table.querySelector('a[href*="/game/show/"]')) return;
    table.dataset.lhStream = '1';

    var headRow = (table.tHead && table.tHead.rows[0]) || table.rows[0];
    if (!headRow) return;
    var headers = Array.prototype.slice.call(headRow.cells);
    var colCount = headers.length;
    var idx = -1;
    headers.forEach(function (c, i) {
      if (idx === -1 && c.textContent.trim().toLowerCase() === CONFIG.insertAfterHeader.toLowerCase()) idx = i;
    });
    var insertAt = idx >= 0 ? idx + 1 : colCount;

    var th = document.createElement('th');
    th.textContent = CONFIG.headerLabel;
    th.className = 'lh-stream-col';
    headRow.insertBefore(th, headRow.cells[insertAt] || null);

    Array.prototype.forEach.call(table.rows, function (row) {
      if (row === headRow) return;
      if (row.cells.length < colCount) {           // month divider / spanning row
        var last = row.cells[row.cells.length - 1];
        if (last) last.colSpan += 1;
        return;
      }
      var td = document.createElement('td');
      td.className = 'lh-stream-col';
      row.insertBefore(td, row.cells[insertAt] || null);

      var link = row.querySelector('a[href*="/game/show/"]');
      var m = link && link.getAttribute('href').match(GAME_LINK);
      if (!m) return;

      var cached = cacheGet(m[1]);
      if (cached !== undefined) { render(td, cached); return; }

      td.dataset.gameId = m[1];
      td.dataset.gameUrl = new URL(link.getAttribute('href'), location.href).href;
      if (io) io.observe(td); else enqueue(td);
    });
  }

  function scan() {
    Array.prototype.forEach.call(document.querySelectorAll('table'), processTable);
  }

  /* ---------- styles ---------- */
  var style = document.createElement('style');
  style.textContent =
    '.lh-stream-col{text-align:center;white-space:nowrap}' +
    '.lh-stream-link{font-weight:600;text-decoration:none}' +
    '.lh-stream-link:hover,.lh-stream-link:focus{text-decoration:underline}';
  document.head.appendChild(style);

  /* ---------- start ---------- */
  // Throttle (not debounce): ads and other scripts change the page constantly,
  // and a debounce kept postponing the scan. This scans within 100ms, guaranteed.
  var pending = false;
  function scheduleScan() {
    if (pending) return;
    pending = true;
    setTimeout(function () { pending = false; scan(); }, 100);
  }
  function start() {
    scan();
    new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();


/* ===== Next Game widget: show date/time on mobile ===== */
(function () {
  'use strict';
  var style = document.createElement('style');
  style.textContent =
    '@media (max-width:768px){' +
    '.game-header.has-title .game-header-center .datetime{' +
    'display:block!important;visibility:visible!important;opacity:1!important;' +
    'height:auto!important;text-align:center;font-size:16px;line-height:1.4;margin-top:4px}' +
    '.game-header.has-title .datetime .day,' +
    '.game-header.has-title .datetime .date,' +
    '.game-header.has-title .datetime .time{' +
    'display:inline!important;visibility:visible!important}' +
    '}';
  document.head.appendChild(style);
})();
/* ===== Leader widgets: team names, Minnesota-only leaders, headshots =====
   Reads player -> team from SportsEngine's league stats list
   (/stats/tab_league_instance_player_stats/<id>.js, 30 players a page),
   sorted the way each widget is sorted, so its top 10 are on page 1.
   Goalie widgets use the list sorted by minutes, because GAA/SV% leaders
   must meet a minimum and a plain GAA sort puts 0.00 backups first.
   Pages through (max 5) only until every player in the widget is found.
   No profile-page lookups (SportsEngine's bot check blocks those).
   Teams are cached in the browser for 3 days. Keeps watching the page,
   so widgets that load late or in a tab clicked later still get labeled.

   Out-of-state players (team tagged "(Wis.)", "(N.D.)", "(Mich.)" etc.)
   are dropped. Skater widgets are rebuilt from the sorted list so they
   still show 10 Minnesota players, re-ranked with ties; players who move
   up get the default photo. Goalie widgets (GAA/SV% have a minimum
   SportsEngine doesn't expose) just lose the out-of-state rows and are
   re-ranked. The featured leader box follows the new No. 1.
   A player who moves up gets their headshot from their team's roster page
   (/roster/show/<team page id>, photos sit in each player's tooltip);
   one request per team, cached with the team names. Profile pages are
   never used (SportsEngine's bot check blocks them). */
(function () {
  var CACHE_KEY = 'lh_leaderTeams_v2';
  var TTL = 3 * 24 * 60 * 60 * 1000;
  var MAX_PAGES = 5;
  var ROWS = 10;
  var OOS = /\((Wis|Wisc|Mich|N\.\s?D|S\.\s?D|Iowa|Ont|Man|Mont)\.?\)\s*$/i;
  var NO_PHOTO = 'https://app-assets3.sportngin.com/app_images/no_photo_neutral.svg';
  var pagesDone = {}, listEnded = {}, lists = {}, busy = false;

  function loadCache() {
    try {
      var c = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
      return (c.t && Date.now() - c.t < TTL) ? c : { t: Date.now(), m: {} };
    } catch (e) { return { t: Date.now(), m: {} }; }
  }
  var cache = loadCache();
  cache.p = cache.p || {}; // player id -> roster photo URL ('' = none)
  var rostersDone = {};
  function saveCache() {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch (e) {}
  }

  function pidOf(href) {
    var m = (href || '').match(/roster_players\/(\d+)/);
    return m ? m[1] : null;
  }
  function param(u, k) {
    var m = u.match(new RegExp('[?&]' + k + '=([^&#]+)'));
    return m ? m[1] : '';
  }
  function isOOS(pid) { return OOS.test(cache.m[pid] || ''); }

  function addStyles() {
    if (document.getElementById('lh-leader-team-css')) return;
    var s = document.createElement('style');
    s.id = 'lh-leader-team-css';
    s.textContent =
      '.widget-leader .lh-team{display:block;font-size:12px;line-height:1.2;color:#777;font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.widget-leader td a.leaderName{display:inline-block;max-width:calc(100% - 40px);vertical-align:middle;}' +
      '.widget-leader td .lh-team{margin-left:40px;margin-top:-2px;}' +
      '.widget-leader .stats-minor .lh-team{font-size:14px;margin-top:4px;}';
    document.head.appendChild(s);
  }

  function targets(w) {
    var out = [];
    w.querySelectorAll('td a.leaderName').forEach(function (a) {
      out.push({ a: a, host: a.parentNode });
    });
    w.querySelectorAll('.stats-minor a[href*="roster_players"]').forEach(function (a) {
      out.push({ a: a, host: a.closest('.stats-minor') });
    });
    out.forEach(function (x) { x.pid = pidOf(x.a.getAttribute('href')); });
    return out.filter(function (x) { return x.pid && x.host; });
  }

  function paint(w) {
    targets(w).forEach(function (x) {
      var team = cache.m[x.pid];
      if (!team || x.host.querySelector('.lh-team')) return;
      var span = document.createElement('span');
      span.className = 'lh-team';
      span.textContent = team;
      x.host.appendChild(span);
    });
  }

  function isGoalie(w) {
    var u = listUrl(w);
    return !!u && /goalie/.test(u);
  }

  // The stats list (without &page=) this widget's players come from
  function listUrl(w) {
    var links = [].map.call(w.querySelectorAll('a[href*="/stats/league_instance/"]'),
      function (a) { return a.getAttribute('href'); });
    if (!links.length) return null;
    var link = links.filter(function (h) { return /order_by=/.test(h); })[0] || links[0];
    var li = (link.match(/league_instance\/(\d+)/) || [])[1];
    var ss = param(link, 'subseason');
    if (!li || !ss) return null;
    var mod = param(link, 'stat_tab') || 'ice_hockey_skater';
    var ob = param(link, 'order_by') || 'hkspts';
    var dir = (param(link, 'order_dir') || 'desc').toLowerCase();
    if (/goalie/.test(mod)) { ob = 'hkgmin'; dir = 'desc'; }
    return '/stats/tab_league_instance_player_stats/' + li + '.js?subseason=' + ss +
      '&stat_module=' + mod + '&order_by=' + ob + '&dir=' + dir;
  }

  // Response is JavaScript: $j(...).replaceWith("<escaped html>")
  // Caches teams; returns the rows in list order with every column's value.
  function readList(text) {
    var m = text.match(/replaceWith\("([\s\S]*)"\)/);
    if (!m) return [];
    var html = m[1].replace(/\\n/g, '\n').replace(/\\(.)/g, '$1');
    var d = new DOMParser().parseFromString(html, 'text/html');
    var rows = [];
    d.querySelectorAll('table').forEach(function (t) {
      var heads = [].map.call(t.querySelectorAll('thead th'), function (h) { return h.textContent.trim(); });
      var ti = heads.indexOf('Team');
      if (ti < 0) return;
      t.querySelectorAll('tbody tr').forEach(function (tr) {
        var a = tr.querySelector('a[href*="roster_players"]');
        var cell = tr.cells[ti];
        if (!a || !cell) return;
        var link = cell.querySelector('a');
        var team = (link && link.getAttribute('title')) || cell.textContent.trim();
        var teamId = link ? ((link.getAttribute('href') || '').match(/page\/show\/(\d+)/) || [])[1] : null;
        var pid = pidOf(a.getAttribute('href'));
        if (!pid || !team) return;
        cache.m[pid] = team;
        var vals = {};
        heads.forEach(function (h, i) { if (tr.cells[i]) vals[h.replace(/\s+/g, '')] = tr.cells[i].textContent.trim(); });
        rows.push({ pid: pid, name: a.textContent.trim(), href: a.getAttribute('href'), vals: vals, teamId: teamId });
      });
    });
    return rows;
  }

  // ---- out-of-state removal ----
  function statKey(w) {
    var th = w.querySelector('thead th.highlight');
    return th ? th.textContent.replace(/\s+/g, '') : '';
  }
  function setRanks(trs) {
    var prev = null, rank = 0;
    trs.forEach(function (tr, i) {
      var v = (tr.cells[2] ? tr.cells[2].textContent.trim() : '');
      if (v !== prev) rank = i + 1;
      prev = v;
      if (tr.cells[0]) tr.cells[0].textContent = rank + '.';
      tr.classList.toggle('highlight', rank === 1);
    });
  }
  function bigPhoto(src) {
    return /_small\./.test(src || '') ? src.replace('_small.', '_medium.') : (src || NO_PHOTO);
  }
  function setFeatured(w, tr) {
    var hl = w.querySelector('.leader-highlight');
    if (!hl || !tr) return;
    var a = tr.querySelector('a.leaderName');
    var pid = pidOf(a && a.getAttribute('href'));
    var cur = hl.querySelector('.stats-minor a[href*="roster_players"]');
    if (!a || !cur || pidOf(cur.getAttribute('href')) === pid) return;
    var major = hl.querySelector('.stats-major');
    if (major && tr.cells[2]) major.textContent = tr.cells[2].textContent.trim();
    cur.setAttribute('href', a.getAttribute('href'));
    cur.setAttribute('title', a.getAttribute('title') || '');
    cur.textContent = a.textContent.trim();
    var old = hl.querySelector('.stats-minor .lh-team');
    if (old) old.remove();
    var photoLink = hl.querySelector('.player_photo a');
    var photo = hl.querySelector('.player_photo img');
    var small = tr.querySelector('img');
    if (photoLink) photoLink.setAttribute('href', a.getAttribute('href'));
    if (photo) photo.setAttribute('src', bigPhoto(small && small.getAttribute('src')));
  }

  // ---- headshots for players who move up ----
  function applyPhoto(pid) {
    var src = cache.p[pid];
    if (!src) return;
    document.querySelectorAll('.widget-leader').forEach(function (w) {
      w.querySelectorAll('tbody tr').forEach(function (tr) {
        var a = tr.querySelector('a.leaderName');
        var img = tr.querySelector('img');
        if (img && a && pidOf(a.getAttribute('href')) === pid && /no_photo/.test(img.getAttribute('src') || '')) img.setAttribute('src', src);
      });
      var cur = w.querySelector('.leader-highlight .stats-minor a[href*="roster_players"]');
      var big = w.querySelector('.leader-highlight .player_photo img');
      if (cur && big && pidOf(cur.getAttribute('href')) === pid && /no_photo/.test(big.getAttribute('src') || '')) big.setAttribute('src', bigPhoto(src));
    });
  }
  function loadPhoto(pid, teamId, ss) {
    if (cache.p[pid] !== undefined) { applyPhoto(pid); return; }
    if (!teamId || !ss || rostersDone[teamId]) return;
    rostersDone[teamId] = true;
    fetch('/roster/show/' + teamId + '?subseason=' + ss, { credentials: 'same-origin' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); })
      .then(function (h) {
        var d = new DOMParser().parseFromString(h, 'text/html');
        d.querySelectorAll('div[id^="player-"]').forEach(function (t) {
          var img = t.querySelector('img');
          var src = img ? (img.getAttribute('src') || '') : '';
          cache.p[t.id.slice(7)] = /roster_player_info/.test(src) ? src : '';
        });
        if (cache.p[pid] === undefined) cache.p[pid] = '';
        saveCache();
        applyPhoto(pid);
      })
      .catch(function () {});
  }

  // Returns false if it needs the stats list first.
  function dropOutOfState(w) {
    var tbody = w.querySelector('table tbody');
    if (!tbody) return true;
    var trs = [].slice.call(tbody.querySelectorAll('tr'));
    var pids = trs.map(function (tr) { var a = tr.querySelector('a.leaderName'); return pidOf(a && a.getAttribute('href')); });
    var hl = w.querySelector('.stats-minor a[href*="roster_players"]');
    var hlPid = pidOf(hl && hl.getAttribute('href'));
    if (!pids.some(isOOS) && !isOOS(hlPid)) return true;

    var base = isGoalie(w) ? null : listUrl(w);
    var rows = base ? lists[base + '&page=1'] : null;
    if (base && !rows) return false;
    if (!rows || !rows.length) {
      // goalie widget, or the list couldn't be loaded: just drop the rows
      trs.forEach(function (tr, i) { if (isOOS(pids[i])) tr.remove(); });
    } else {
      var key = statKey(w);
      var mn = rows.filter(function (r) { return !OOS.test(cache.m[r.pid] || ''); }).slice(0, trs.length || ROWS);
      var byPid = {}, newcomers = [];
      trs.forEach(function (tr, i) { byPid[pids[i]] = tr; });
      var template = trs[0];
      var photoTemplate = w.querySelector('img[src*="no_photo"]');
      var noPhoto = photoTemplate ? photoTemplate.getAttribute('src') : NO_PHOTO;
      trs.forEach(function (tr) { tr.remove(); });
      mn.forEach(function (r) {
        var tr = byPid[r.pid];
        if (!tr) {
          tr = template.cloneNode(true);
          tr.querySelectorAll('.lh-team').forEach(function (s) { s.remove(); });
          tr.querySelectorAll('a[href*="roster_players"]').forEach(function (a) { a.setAttribute('href', r.href); });
          var nm = tr.querySelector('a.leaderName');
          if (nm) { nm.textContent = r.name; nm.setAttribute('title', "View " + r.name + "'s Player Profile"); }
          var img = tr.querySelector('img');
          if (img) img.setAttribute('src', cache.p[r.pid] || noPhoto);
          if (tr.cells[2] && r.vals[key] != null) tr.cells[2].textContent = r.vals[key];
          newcomers.push(r);
        }
        tbody.appendChild(tr);
      });
    }
    var left = [].slice.call(tbody.querySelectorAll('tr'));
    setRanks(left);
    setFeatured(w, left[0]);
    if (newcomers && newcomers.length) {
      var ss = param(base, 'subseason');
      newcomers.forEach(function (r) { loadPhoto(r.pid, r.teamId, ss); });
    }
    return true;
  }

  function run() {
    var widgets = document.querySelectorAll('.widget-leader');
    if (!widgets.length) return;
    addStyles();
    var needList = [];
    widgets.forEach(function (w) {
      if (!dropOutOfState(w)) needList.push(w);
      paint(w);
    });
    if (busy) return;

    // Next list page needed: a widget still missing a team, or a skater
    // widget with an out-of-state player that needs its sorted list.
    var job = null;
    [].some.call(widgets, function (w) {
      var base = listUrl(w);
      if (!base) return false;
      if (needList.indexOf(w) >= 0 && !pagesDone[base + '&page=1']) {
        job = { base: base, url: base + '&page=1' }; return true;
      }
      var missing = targets(w).some(function (x) { return !cache.m[x.pid]; });
      if (!missing || listEnded[base]) return false;
      for (var p = 1; p <= MAX_PAGES; p++) {
        if (!pagesDone[base + '&page=' + p]) { job = { base: base, url: base + '&page=' + p }; return true; }
      }
      return false;
    });
    if (!job) return;

    busy = true;
    pagesDone[job.url] = true;
    fetch(job.url, { credentials: 'same-origin', headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); })
      .then(function (t) {
        var rows = readList(t);
        lists[job.url] = rows;
        if (rows.length < 30) listEnded[job.base] = true;
      })
      .catch(function () { listEnded[job.base] = true; lists[job.url] = lists[job.url] || []; })
      .then(function () {
        saveCache();
        busy = false;
        run(); // rebuild/paint, then fetch the next page if still needed
      });
  }

  var timer = null;
  function schedule() {
    if (timer) return;
    timer = setTimeout(function () { timer = null; run(); }, 250);
  }
  function start() {
    run();
    new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var added = muts[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var n = added[j];
          if (n.nodeType !== 1 || n.className === 'lh-team') continue;
          if (n.tagName === 'TR' && n.closest('.widget-leader')) continue; // our own rebuild
          if (n.matches('.widget-leader, .widget-leader *') || n.querySelector('.widget-leader')) { schedule(); return; }
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
    // Backup in case a widget changes without adding nodes: re-check for a minute
    var tries = 0;
    var iv = setInterval(function () { run(); if (++tries >= 60) clearInterval(iv); }, 1000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();

/* ===== Schedule tag filter (Class, Section, Region, School Type) ===== */
/*
 * SportsEngine's day schedule shows the Class / Section / Region / School Type
 * dropdowns and adds tags[]=... to the address, but its server ignores the tags
 * and returns every game. The league stats pages do honor the same tags, so this
 * asks the team stats page which teams carry the chosen tags, then hides the
 * games in which neither team matches.
 *
 * Speed: the stats pages are requested in parallel (each takes ~2 seconds on
 * SportsEngine's side), the schedule updates as soon as the first page arrives,
 * and the team list for each filter is remembered in the browser for a day.
 */
(function () {
  'use strict';
  var FIRST_PAGES = 4, PAGES = 8, CACHE_MS = 24 * 60 * 60 * 1000;

  function selectedTags() {
    var p = new URLSearchParams(location.search);
    return { tags: p.getAll('tags[]').filter(Boolean), match: p.get('tag_match') || 'all' };
  }
  function cacheKey(li, sub, sel) { return 'lh_tagteams_' + li + '_' + sub + '_' + sel.match + '_' + sel.tags.slice().sort().join('|'); }
  function cacheGet(k) {
    try { var v = JSON.parse(localStorage.getItem(k)); return v && Date.now() - v.t < CACHE_MS ? v.n : null; } catch (e) { return null; }
  }
  function cacheSet(k, n) { try { localStorage.setItem(k, JSON.stringify({ t: Date.now(), n: n })); } catch (e) {} }

  function statsPage(li, sub, sel, page) {
    var q = new URLSearchParams([['subseason', sub], ['tab', 'league_instance_team_stats'],
      ['stat_module', 'ice_hockey_team_scoring'], ['order_by', 'pts'], ['dir', 'desc'], ['page', String(page)]]);
    sel.tags.forEach(function (t) { q.append('tags[]', t); });
    q.append('tag_match', sel.match);
    return fetch('/stats/league_instance/' + li + '?' + q.toString(), { credentials: 'same-origin' })
      .then(function (res) { if (!res.ok) throw new Error('stats ' + res.status); return res.text(); })
      .then(function (html) {
        var table = new DOMParser().parseFromString(html, 'text/html').querySelector('table.statTable');
        if (!table) return [];
        return Array.prototype.map.call(table.querySelectorAll('tbody tr'), function (r) {
          var cell = r.querySelector('td, th');
          return cell ? cell.textContent.replace(/\s+/g, ' ').trim() : '';
        }).filter(Boolean);
      });
  }

  function note(form, text) {
    var el = document.getElementById('lh-tagfilter-note');
    if (!el) {
      el = document.createElement('div');
      el.id = 'lh-tagfilter-note';
      el.style.cssText = 'margin:8px 0;font-size:13px;color:#555;';
      form.parentNode.insertBefore(el, form.nextSibling);
    }
    el.textContent = text;
  }

  // Start right away: the stats lookup needs only the address, so it begins
  // while the rest of the page (ads, widgets) is still loading.
  var m = location.pathname.match(/\/schedule\/day\/league_instance\/(\d+)/);
  var sub = new URLSearchParams(location.search).get('subseason');
  var sel = selectedTags();
  if (!m || !sub || !sel.tags.length) return;

  // Hide the game rows until the filter is applied, so unfiltered games don't flash.
  var style = document.createElement('style');
  style.textContent = 'tr.compactGameList{visibility:hidden}';
  (document.head || document.documentElement).appendChild(style);
  var unhideTimer = setTimeout(function () { style.remove(); }, 20000); // safety net

  var k = cacheKey(m[1], sub, sel), hit = cacheGet(k);
  var teams = new Set(hit || []), complete = !!hit, failed = false, firstSeen = !!hit;
  var listeners = [];
  function changed() { listeners.forEach(function (f) { f(); }); }

  if (!hit) {
    // Browsers open at most 6 connections to one site, so ask for the first 4
    // pages (enough for any single filter: 30 teams a page) and only ask for
    // more if page 4 comes back full.
    var pending = 0;
    var fetchPage = function (p) {
      pending++;
      statsPage(m[1], sub, sel, p).then(function (names) {
        names.forEach(function (n) { teams.add(n); });
        if (!firstSeen && teams.size) { firstSeen = true; changed(); }
        if (names.length >= 30 && p >= FIRST_PAGES && p < PAGES) fetchPage(p + 1);
      }).catch(function (e) {
        failed = true;
        console.warn('Schedule tag filter:', e);
      }).then(function () {
        if (--pending) return;
        complete = true;
        if (!failed) cacheSet(k, Array.from(teams));
        changed();
      });
    };
    for (var p = 1; p <= FIRST_PAGES; p++) fetchPage(p);
  }

  function whenRowsReady(cb) {
    var tries = 0;
    (function look() {
      var form = document.getElementById('tagGroups-filterable-schedule-choices');
      var rows = form && Array.prototype.filter.call(document.querySelectorAll('table tr'), function (r) {
        return r.querySelector('a[href*="game/show"]');
      });
      // The table is complete once the parser has moved past it (or the page is done).
      var tbl = rows && rows.length && rows[0].closest('table');
      var loaded = document.readyState !== 'loading' ||
        !!(tbl && (tbl.nextElementSibling || (tbl.parentElement && tbl.parentElement.nextElementSibling)));
      if (form && rows.length && loaded) return cb(form, rows);
      if (form && loaded && !rows.length) { style.remove(); return; }
      if (++tries < 300) setTimeout(look, 50); else style.remove();
    })();
  }

  whenRowsReady(function (form, gameRows) {
    var rowTeams = gameRows.map(function (r) {
      return Array.prototype.map.call(r.querySelectorAll('a[href*="/page/show/"]'), function (a) {
        return a.textContent.replace(/\s+/g, ' ').trim();
      });
    });
    function render() {
      if (failed && complete && !teams.size) {
        gameRows.forEach(function (r) { r.style.display = ''; });
        note(form, '');
      } else if (firstSeen || complete) {
        var shown = 0;
        gameRows.forEach(function (r, i) {
          var keep = rowTeams[i].some(function (n) { return teams.has(n); });
          r.style.display = keep ? '' : 'none';
          if (keep) shown++;
        });
        var label = sel.tags.join(', ');
        note(form, shown ? 'Showing ' + shown + ' of ' + gameRows.length + ' games: ' + label + (complete ? '' : ' (still loading…)')
                         : (complete ? 'No games match ' + label + ' on this day.' : 'Filtering games…'));
      } else {
        note(form, 'Filtering games…');
        return;
      }
      clearTimeout(unhideTimer);
      style.remove();
    }
    listeners.push(render);
    render();
  });
})();

/* ===== Game pages on phones: date/location below the line score =====
   SportsEngine's mobile layout lets the date/location bar (ul.game_info_bar_v2)
   sit on top of the line score team names, worst with long tournament
   locations. Below 768px this stacks logos, then line score, then the bar.
   (Replaces legacy-hockey-custom-code/legacy-hockey-mobile-fix.js, with a
   full-width rule added so the scoreboard doesn't collapse.) */
(function () {
  if (document.getElementById('lh-gameinfo-mobile-css')) return;
  var s = document.createElement('style');
  s.id = 'lh-gameinfo-mobile-css';
  s.textContent =
    '@media screen and (max-width:768px){' +
      'body #GameShowScoreboardSimple{display:flex!important;flex-direction:column!important;width:100%!important;box-sizing:border-box!important;}' +
      'body #GameShowScoreboardSimple>.game-header{order:1!important;}' +
      'body #GameShowScoreboardSimple>table{order:2!important;}' +
      'body #GameShowScoreboardSimple>ul.game_info_bar_v2{order:3!important;position:static!important;top:auto!important;left:auto!important;right:auto!important;bottom:auto!important;transform:none!important;float:none!important;clear:both!important;width:auto!important;margin:20px 0!important;padding:15px 10px!important;}' +
      'body ul.game_info_bar_v2 li.location,body ul.game_info_bar_v2 li.location a{white-space:normal!important;overflow-wrap:break-word!important;max-width:100%!important;line-height:1.5!important;}' +
      'body .game-header-center,body .game-header-center .datetime{display:inline-block!important;visibility:visible!important;opacity:1!important;}' +
    '}' +
    '@media screen and (max-width:480px){' +
      'body ul.game_info_bar_v2{padding:20px 10px!important;}' +
      'body ul.game_info_bar_v2 li.location{font-size:14px!important;}' +
    '}';
  document.head.appendChild(s);
})();

/* ===== Mobile nav labels under the sport-header icons =====
   On phones SportsEngine shows only icons in the Home / Schedule / Stats /
   Standings bar. This shows the text label under each icon. Same CSS as the
   team pages' head code (legacy-hockey-mobile-nav/mobile-styles.css), added
   here so league pages like MSHSL get it too. Public view only. */
(function () {
  if (document.getElementById('lh-mobile-nav-css')) return;
  var s = document.createElement('style');
  s.id = 'lh-mobile-nav-css';
  s.textContent = "#sport-header .sport-tools{margin:10px 0}@media only screen and (max-width:1024px){#sport-header .sport-tools{padding:0 10px}}#sport-header .sport-tools ul li{display:inline-block;float:left;border:0;margin:0 4px 0 0}@media only screen and (max-width:768px){#sport-header .sport-tools{padding:0 10px}#sport-header .sport-tools ul li a{cursor:pointer;-moz-osx-font-smoothing:grayscale;-webkit-font-smoothing:antialiased;display:block;font:bold 9px/1.5 \"Open Sans\",sans-serif;padding:10px 14px;text-align:left;letter-spacing:-1.1px;text-decoration:none;overflow-wrap:normal;width:100%;background:#fff;color:#222;border:none}#sport-header .sport-tools ul li{border:0;font-size:12px;margin:0}#sport-header .sport-tools ul li a{text-align:left;padding:5px}}#sport-header .sport-tools ul #tool-home a:before{content:\"\\f015\"}#sport-header .sport-tools ul #tool-roster a:before{content:\"\\f007\"}#sport-header .sport-tools ul #tool-game-schedule a:before{content:\"\\f133\"}#sport-header .sport-tools ul #tool-player-stats a:before{content:\"\\f080\"}#sport-header .sport-tools ul #tool-team-stats a:before{content:\"\\f1fe\"}#sport-header .sport-tools ul #tool-standings a:before{content:\"\\f1b3\"}#sport-header .sport-tools ul #tool-bracket a:before{content:\"\\f0e8\"}#sport-header .sport-tools ul #tool-photo a:before{content:\"\\f03e\"}#sport-header .sport-tools ul #tool-video a:before{content:\"\\f1c8\"}#sport-header .sport-tools ul #tool-posts a:before{content:\"\\f086\"}#sport-header .sport-tools ul .tool-yellow-admin a:before{content:\"\\f013\"}#sport-header .sport-tools ul .tool-yellow-manage-team a:before{content:\"\\f024\"}#sport-header .sport-tools ul.tools{width:100%}#sport-header .sport-tools .button-tool{float:left}#sport-header .sport-tools #autoRefreshBar li,#sport-header .sport-tools li{display:inline;float:left}#sport-header .sport-tools li.tool-yellow{border-color:#edc52c}#sport-header .sport-tools li.tool-yellow a{background:url(https://app-assets1.sportngin.com/app_images/sport-header/btnsBG-yl.gif) repeat-x #fddd40;border-color:#ffc;color:#807540}#sport-header .sport-tools li.tool-yellow:hover{border-color:#dda300;color:#594100}#sport-header .sport-tools li.tool-yellow:hover a{background-color:#fddd40;background-position:0 -80px;border-color:#ffc;color:#1a1a1a}#sport-header .sport-tools li.tool-yellow:active{border-color:#dda300;color:#594100}#sport-header .sport-tools li.tool-yellow:active a{background-color:#fddd40;background-position:0 -160px;color:#333}.sport-tools li{display:inline-block;float:left;border:3px solid transparent}";
  document.head.appendChild(s);
})();
