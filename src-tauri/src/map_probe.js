(async () => {
  const input = __PROBE_PAYLOAD__;
  const invoke = window.__TAURI_INTERNALS__.invoke;
  let map, element;
  const report = async data => { try { await invoke('plugin:event|emit', { event: input.event, payload: data }); } finally { map?.destroy(); element?.remove(); } };
  try {
    if (!window.AMap?.Map) {
      const config = await invoke('get_map_config');
      if (!config.key || !config.securityJsCode) { await report({ ready: false, reason: 'JS 地图配置尚未完整保存' }); return; }
      window._AMapSecurityConfig = { securityJsCode: config.securityJsCode };
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('地图脚本未能加载')), 20000);
        window.__shituProbeReady = () => { clearTimeout(timer); delete window.__shituProbeReady; resolve(); };
        const script = document.createElement('script'); script.onerror = () => { clearTimeout(timer); reject(new Error('地图脚本网络错误')); };
        script.src = 'https://webapi.amap.com/maps?' + new URLSearchParams({ v: '2.0', key: config.key, callback: '__shituProbeReady' }); document.head.appendChild(script);
      });
    }
    element = document.createElement('div'); element.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:99999;background:#fff'; document.body.appendChild(element);
    map = new window.AMap.Map(element, { viewMode: '2D', zoom: 13, center: input.parts[0].path[0], resizeEnable: true });
    const lines = input.parts.map(part => new window.AMap.Polyline({ path: part.path, strokeWeight: 5, strokeColor: '#3778d6' })); map.add(lines); map.setFitView(lines);
    const same = lines.every((line, index) => { const path = line.getPath(); return path.length === input.parts[index].path.length && path.every((point, offset) => Math.abs(point.getLng() - input.parts[index].path[offset][0]) < 0.000001 && Math.abs(point.getLat() - input.parts[index].path[offset][1]) < 0.000001); });
    await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('地图底图未完成加载')), 15000); map.on('complete', () => { clearTimeout(timer); resolve(); }); });
    await report({ ready: true, geometryMatches: same, polylines: lines.length, vertices: input.parts.reduce((sum, part) => sum + part.path.length, 0) });
  } catch { await report({ ready: false, reason: '地图脚本或底图未能加载，请在应用中检查 JS 配置和网络' }); }
})();
