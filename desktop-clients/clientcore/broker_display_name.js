(function () {
  if (window.__RTX5_BROKER_DISPLAY__) return;

  var storageKey = 'rtx5_broker_routing_handles_v1';
  var provenanceKey = 'rtx5_broker_routing_provenance_v1';
  var changeEvent = 'rtx:broker-routing-handles';
  var knownHandles = new Set();
  var owners = Object.create(null);
  var globalHandles = new Set();

  function identity(value) {
    return String(value == null ? '' : value).trim().replace(/\/+$/, '').toLowerCase();
  }

  function ownerId(row) {
    return String(row.broker_id || row.brokerId || row.BROKER_ID || '').trim();
  }

  function endpoint(row) {
    var value = String(row.server_url || row.serverUrl || row.apiHost || row.API_HOST || row.backend_url
      || row.tcp_addr || row.target_tcp || row.TCP_SERVER_ADDR || '').trim();
    try {
      var url = new URL(value);
      if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) {
        return url.origin + url.pathname.replace(/\/+$/, '') + url.search + url.hash;
      }
    } catch { /* TCP endpoints are host:port strings. */ }
    return identity(value);
  }

  function addHandles(values) {
    if (!Array.isArray(values)) return false;
    var changed = false;
    values.forEach(function (value) {
      if (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) return;
      var handle = identity(value);
      if (handle && !knownHandles.has(handle)) {
        knownHandles.add(handle);
        changed = true;
      }
    });
    return changed;
  }

  function addJournal(journal) {
    try {
      return addHandles(JSON.parse(journal || '[]'));
    } catch {
      return false;
    }
  }

  function saveJournal(scoped, hard) {
    try {
      var previous = window.localStorage.getItem(storageKey);
      addJournal(previous);
      var journal = JSON.stringify(Array.from(knownHandles).sort());
      var provenanceChanged = false;
      var previousProvenance = window.localStorage.getItem(provenanceKey);
      var previousHandles = new Set();
      try {
        var oldHandles = JSON.parse(previous || '[]');
        if (Array.isArray(oldHandles)) previousHandles = new Set(oldHandles.map(identity));
        var saved = JSON.parse(previousProvenance || 'null');
        var covered = JSON.parse(saved && saved.snapshot || '[]');
        if (saved && saved.owners && Array.isArray(covered) && covered.every(function (handle) { return previousHandles.has(handle); })) {
          owners = Object.assign(Object.create(null), saved.owners);
          if (Array.isArray(saved.globalHandles)) saved.globalHandles.forEach(function (handle) { globalHandles.add(handle); });
        }
      } catch { /* An old journal may have no owner data. */ }
      (scoped || []).forEach(function (entry) {
        var handle = entry[0];
        if (previousHandles.has(handle) && !owners[handle]) return;
        owners[handle] = Array.from(new Set((Array.isArray(owners[handle]) ? owners[handle] : []).concat(entry[1]))).sort();
      });
      (hard || []).map(identity).filter(Boolean).forEach(function (handle) { globalHandles.add(handle); });
      if (scoped && hard) {
        var provenance = JSON.stringify({ snapshot: journal, owners: owners, globalHandles: Array.from(globalHandles).sort() });
        if (previousProvenance !== provenance) {
          window.localStorage.setItem(provenanceKey, provenance);
          provenanceChanged = true;
        }
      }
      if (scoped && hard && previous !== journal) window.localStorage.setItem(storageKey, journal);
      return provenanceChanged;
    } catch { /* Storage may be unavailable in an embedded browser. */ }
    return false;
  }

  function publishChanges() {
    window.dispatchEvent(new CustomEvent(changeEvent, { detail: Array.from(knownHandles) }));
  }

  function rememberRows(rows, current) {
    var hard = [];
    var scoped = [];
    rows.forEach(function (row) {
      if (!row) return;
      var owner = ownerId(row);
      var scope = JSON.stringify([owner, endpoint(row)]);
      var ids = [row.BROKER_ID, row.broker_id, row.brokerId, row.FEED_BROKER_ID, row.feed_broker_id, row.feedBrokerId];
      if (current) hard.push.apply(hard, ids);
      [row.lookupOnlyHandles, row.lookup_only_handles, row.BROKER_LOOKUP_ONLY_HANDLES].forEach(function (values) {
        if (Array.isArray(values)) hard.push.apply(hard, values);
      });
      ids.concat(row.BROKER_LOOKUP_ALIAS, row.lookup_alias, row.lookupAlias,
        row.aliases || [], row.captionRoutingIds || []).forEach(function (value) {
        if (!owner) hard.push(value);
        else if ((typeof value === 'string' || typeof value === 'number' && Number.isFinite(value)) && identity(value)) {
          scoped.push([identity(value), scope]);
        }
      });
    });
    var changed = addHandles(hard.concat(scoped.map(function (entry) { return entry[0]; })));
    if (!knownHandles.size) return;
    var provenanceChanged = saveJournal(scoped, hard);
    if (changed || provenanceChanged) publishChanges();
  }

  function sanitize(value, row) {
    var label = String(value == null ? '' : value).trim();
    var normalized = identity(label);
    var owner = row && ownerId(row);
    var address = row && endpoint(row);
    function isHandle(handle) {
      if (row && [row.tcp_addr, row.target_tcp, row.TCP_SERVER_ADDR].some(function (address) { return address && identity(address) === handle; })) return true;
      if (!knownHandles.has(handle)) return false;
      var claims = owners[handle];
      return !owner || globalHandles.has(handle) || !Array.isArray(claims) || !claims.length
        || claims.includes(owner) || claims.includes(JSON.stringify([owner, ''])) || claims.includes(JSON.stringify([owner, address]));
    }
    if (!normalized || isHandle(normalized)) return 'Broker';
    for (var i = normalized.indexOf('('); i !== -1; i = normalized.indexOf('(', i + 1)) {
      if (isHandle(identity(normalized.slice(0, i)))) return 'Broker';
    }
    return label;
  }

  saveJournal();
  window.addEventListener(changeEvent, function (event) {
    addHandles(event.detail);
    saveJournal();
  });
  window.addEventListener('storage', function (event) {
    if (event.key === provenanceKey) saveJournal();
    else if (event.key === storageKey && addJournal(event.newValue)) {
      saveJournal();
      publishChanges();
    }
  });
  window.__RTX5_BROKER_DISPLAY__ = { rememberRows: rememberRows, sanitize: sanitize };
  rememberRows([window.__RTX5_RUNTIME_CONFIG__], true);
})();
