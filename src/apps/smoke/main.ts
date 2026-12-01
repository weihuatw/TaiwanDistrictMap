import './style.css';
import { Marker, type MapMouseEvent } from 'maplibre-gl';
import type { FeatureCollection, Point } from 'geojson';
import { BoundaryRepository } from '../../map-core/boundaries';
import { createMap } from '../../map-core/create-map';
import { RegionNavigator } from '../../map-core/navigation';
import { createRegionLayer } from '../../map-core/region-layer';
import type { Region } from '../../map-core/types';
import type { HashRouter, Route } from '../../routing/hash-router';
import { createMapShell } from '../../ui/map-shell';
import { setExternalLink } from '../../ui/safe-dom';
import { addSmokeLayers, layerIds, updateSmokeReports } from './layers';
import { smokeTurnstile } from './turnstile';

const county = '63000';
const api = import.meta.env.VITE_SMOKE_API_URL || 'https://taiwan-district-map-smoke.nick2100.workers.dev';
const typeLabels = { smoking: '看到有人吸菸', smell: '聞到菸味' };
const frequencyLabels = { often: '頻繁', sometimes: '偶爾' };
const timeLabels: Record<string, string> = { morning: '早上', afternoon: '下午', evening: '晚上', night: '深夜' };
type Report = {
  id: string; lon: number; lat: number; kind: keyof typeof typeLabels; frequency: keyof typeof frequencyLabels;
  observed: string; periods: string; note: string; votes: number;
};
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date());

export function startSmokeApp(root: HTMLElement, routing?: HashRouter) {
  const lifetime = new AbortController();
  const boundaries = new BoundaryRepository(`${import.meta.env.BASE_URL}data/`);
  const base = `${import.meta.env.BASE_URL}data/smoke/`;
  let map: ReturnType<typeof createMap> | undefined;
  let regions: ReturnType<typeof createRegionLayer> | undefined;
  let reports: Report[] = [];
  let sitekey: string | null = null;
  let placement = false, pending = false, request = 0, routeRequest = 0;
  let position: [number, number] | undefined;
  let reportId = '';
  let marker: Marker | undefined;
  let locationMarker: Marker | undefined;
  let locationWatch: number | undefined;
  let widgetCleanup: (() => void) | undefined;
  let challenge: { action: string; token: string } | undefined;
  const supported = new Set<string>();
  const voted = new Set<string>();
  const shown: Record<keyof typeof layerIds, boolean> = { points: true, heat: true, banned: true, designated: true };

  const choose = (region: Region) => { if (region.properties.countyCode === county) nav.selectTown(region); };
  const home = () => void restoreRoute({ theme: 'smoke', ids: [county], query: '' });
  const back = () => {
    if (pending) return;
    if (el<HTMLFormElement>('form').hidden && !placement) { home(); return; }
    cancelReport();
  };
  const shell = createMapShell(root, {
    routing, brandTitle: '菸害熱區', pageTitle: '臺北市菸害熱區地圖', showSelectionCard: false,
    getCamera: () => regions?.camera(), onChoose: choose, onBack: back, onHome: home,
    onNavigate: home, onPanelChange: () => regions?.scheduleLabels(),
    loadingText: '載入臺北市行政區…', errorText: '臺北市行政區載入失敗，請重試。',
    sourceIntro: '禁菸範圍與指定吸菸區由臺北市政府衛生局提供。菸害熱度來自民眾回報。',
  });
  root.classList.add('smoke-page');
  shell.mapContainer.setAttribute('aria-label', '臺北市菸害熱點、熱區與吸菸區域');
  const sourceLinks = [
    ['臺北市禁止吸菸地圖', 'https://data.gov.tw/dataset/179014'],
    ['臺北市指定吸菸區', 'https://data.taipei/dataset/detail?id=8b2fcdeb-d14b-46c4-92d8-66ad07b96a91'],
  ];
  for (const [name, url] of sourceLinks) {
    const link = document.createElement('a');
    link.textContent = name;
    setExternalLink(link, url);
    shell.sourceContent.append(link, document.createElement('br'));
  }
  shell.viewExtra.innerHTML = `
    <fieldset class="smoke-layers"><legend>顯示圖層</legend>
      <label><input type="checkbox" data-layer="points" checked>熱點</label>
      <label><input type="checkbox" data-layer="heat" checked>熱區</label>
      <label><input type="checkbox" data-layer="banned" checked>禁菸區域</label>
      <label><input type="checkbox" data-layer="designated" checked>指定吸菸區</label>
    </fieldset>
    <div class="smoke-legend"><span aria-hidden="true"></span>加權回報熱度　低 → 高 <small>近 30 天</small></div>
    <p class="smoke-key"><i></i>禁菸範圍　<b></b>指定吸菸區</p>
    <div class="smoke-actions"><button type="button" data-s="start">回報熱點</button> <button type="button" data-s="locate">定位附近</button>
      <button type="button" data-s="refresh">更新</button></div>
    <p class="smoke-status" data-s="status" role="status"></p>`;
  shell.infoExtra.innerHTML = `
    <form data-s="form" class="smoke-form" hidden>
      <h2>回報熱點</h2><p data-s="position"></p>
      <label>類型<select name="kind"><option value="smoking">看到有人吸菸</option><option value="smell">聞到菸味</option></select></label>
      <label>頻率<select name="frequency"><option value="sometimes">偶爾（近 30 天 1–2 天）</option><option value="often">頻繁（近 30 天至少 3 天）</option></select></label>
      <label>最近觀察日期<input name="observed" type="date" required></label>
      <fieldset><legend>常見時段（選填）</legend>${Object.entries(timeLabels).map(([k, v]) => `<label><input type="checkbox" name="period" value="${k}">${v}</label>`).join(' ')}</fieldset>
      <label>備註（選填）<input name="note" type="text" maxlength="120" placeholder="請勿寫入店家名稱、姓名或門牌"></label>
      <p>送出後將立即公開選點座標與備註。</p>
      <div data-s="verify-report"></div><p data-s="form-status" role="status"></p>
      <div class="smoke-actions"><button data-s="submit" disabled>送出回報</button>
      <button data-s="repin" type="button">重新選點</button><button data-s="cancel" type="button">取消</button></div>
    </form>
    <section data-s="detail" class="smoke-detail" aria-label="地圖詳細資訊" hidden></section>
    <p class="smoke-disclosure">熱區彙整民眾觀察。聞到菸味時，請選擇實際聞到的位置。</p>`;
  const el = <T extends HTMLElement = HTMLElement>(key: string) => root.querySelector<T>(`[data-s="${key}"]`)!;
  const form = el<HTMLFormElement>('form');
  const status = (text: string) => { el('status').textContent = text; };
  const setFormStatus = (text: string) => { el('form-status').textContent = text; };
  const setDisabled = (value: boolean) => { el<HTMLButtonElement>('submit').disabled = value; };
  const opts = { signal: lifetime.signal };
  function expand(element: HTMLElement) {
    const handle = root.querySelector<HTMLButtonElement>('[data-ui="info-toggle"]');
    if (matchMedia('(max-width:760px)').matches && handle?.getAttribute('aria-expanded') === 'false') handle.click();
    element.scrollIntoView({ block: 'nearest' });
  }
  const nav = new RegionNavigator(file => boundaries.load(file), (view, restore = false) => {
    const ids = [county, ...(view.selected ? [view.selected.properties.code] : [])];
    const route = { theme: 'smoke' as const, ids, query: '' };
    const camera = routing?.consumeRouteCamera(route);
    if (camera) view.camera = camera;
    routing?.commit(route);
    shell.render(view);
    const hint = root.querySelector<HTMLElement>('[data-ui="hint-text"]');
    if (hint) hint.textContent = '點選熱點或吸菸區查看明細';
    regions?.render(view, [], restore);
  }, busy => shell.setBusy(busy), (error, retry) => shell.showError(error, retry));

  async function restoreRoute(route: Route) {
    const ticket = ++routeRequest;
    const district = route.ids[0] === county && /^63000\d{3}$/.test(route.ids[1] ?? '') ? route.ids[1] : undefined;
    if (district) {
      const towns = await boundaries.load(`towns/${county}.geojson`).catch(() => null);
      if (ticket !== routeRequest || lifetime.signal.aborted) return;
      if (towns?.features.some(region => region.properties.code === district)) return nav.restorePath([county, district], true);
    }
    return nav.restorePath([county], true);
  }
  function reportGeoJSON(): FeatureCollection<Point> {
    return { type: 'FeatureCollection', features: reports.map(report => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: [report.lon, report.lat] },
      properties: { id: report.id, weight: 1 + (report.frequency === 'often' ? .5 : 0) + .25 * Math.min(4, report.votes) },
    })) };
  }
  function applyLayers() {
    if (!map) return;
    for (const key of Object.keys(layerIds) as (keyof typeof layerIds)[]) {
      for (const id of layerIds[key]) if (map.map.getLayer(id)) map.map.setLayoutProperty(id, 'visibility', shown[key] ? 'visible' : 'none');
    }
  }
  async function refresh() {
    const ticket = ++request;
    try {
      const response = await fetch(`${api}/v1/reports`, { signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]) });
      if (!response.ok) throw new Error();
      const next = await response.json() as { reports: Report[]; sitekey: string | null };
      if (ticket !== request || lifetime.signal.aborted) return false;
      reports = next.reports;
      sitekey = next.sitekey;
      if (map) updateSmokeReports(map.map, reportGeoJSON());
      status(reports.length ? `近 30 天共 ${reports.length} 筆回報` : '近 30 天尚無回報');
      return true;
    } catch {
      if (ticket === request && !lifetime.signal.aborted) status('熱點資料暫時無法載入，請按「更新」重試。');
      return false;
    }
  }

  function clearWidget() {
    widgetCleanup?.();
    widgetCleanup = undefined;
    challenge = undefined;
  }
  function renderText(parent: HTMLElement, tag: string, text: string) {
    const entry = document.createElement(tag);
    entry.textContent = text;
    parent.append(entry);
    return entry;
  }
  async function verify(target: HTMLElement, action: string, callback: (token: string) => void, message: (text: string) => void) {
    clearWidget();
    target.replaceChildren();
    if (!sitekey) { message('驗證服務暫時無法使用，請先更新地圖。'); return; }
    let cancelled = false;
    let remove: (() => void) | undefined;
    widgetCleanup = () => { cancelled = true; remove?.(); };
    try {
      const widget = await smokeTurnstile();
      if (cancelled || lifetime.signal.aborted) return;
      const id = widget.render(target, { sitekey, action, appearance: 'interaction-only', language: 'zh-TW',
        callback, 'expired-callback': () => { challenge = undefined; callback(''); },
        'error-callback': () => { callback(''); message('驗證暫時無法完成，請重試。'); },
      });
      remove = () => widget.remove(id);
    } catch { if (!cancelled) message('無法載入驗證，請重試。'); }
  }
  function place() {
    placement = true;
    status('點選地圖指定觀察位置。');
    form.hidden = true;
    el('detail').hidden = true;
    clearWidget();
  }
  function cancelReport() {
    clearWidget();
    placement = false; position = undefined; reportId = '';
    form.hidden = true;
    form.reset();
    marker?.remove();
    status('');
  }
  function selectPosition(lon: number, lat: number) {
    position = [lon, lat]; placement = false;
    if (!reportId) reportId = crypto.randomUUID();
    if (map) {
      if (!marker) marker = new Marker({ color: '#27304e' });
      marker.setLngLat(position).addTo(map.map);
    }
    el('position').textContent = `公開位置 ${lat.toFixed(6)}, ${lon.toFixed(6)}`;
    status('');
    form.hidden = false;
    const date = form.elements.namedItem('observed') as HTMLInputElement;
    date.max = today();
    date.min = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(Date.now() - 29 * 86400000);
    if (!date.value) date.value = date.max;
    setDisabled(true);
    setFormStatus('正在進行安全驗證…');
    void verify(el('verify-report'), 'smoke_report', token => {
      if (!token) { setDisabled(true); return; }
      challenge = { action: 'smoke_report', token };
      setDisabled(false); setFormStatus('');
    }, setFormStatus);
    expand(form);
  }
  async function post(endpoint: string, payload: object) {
    const response = await fetch(api + endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]),
    });
    if (response.ok) return response.json();
    const { error } = await response.json();
    throw new Error(error === 'invalid' ? '請確認選點在臺北市，日期在近 30 天內，備註為 120 字以內的單行文字。'
      : error === 'limit' ? '今天的回報次數已達上限。'
      : error === 'verification' ? '驗證失效，請再次驗證。'
      : error === 'not_found' ? '這筆回報已移除或超過 30 天。' : '暫時無法送出，請稍後再試。');
  }

  function reportDetails(items: Report[]) {
    const detail = el('detail');
    clearWidget();
    detail.replaceChildren();
    detail.hidden = false;
    renderText(detail, 'h2', items.length > 1 ? `附近熱點（${items.length} 筆）` : '熱點回報');
    for (const report of items) {
      const card = document.createElement('article');
      card.className = 'smoke-card';
      renderText(card, 'h3', typeLabels[report.kind]);
      renderText(card, 'p', `${frequencyLabels[report.frequency]} · 最近觀察 ${report.observed}`);
      const times = report.periods.split(',').map(p => timeLabels[p]).filter(Boolean);
      if (times.length) renderText(card, 'p', times.join('、'));
      if (report.note) renderText(card, 'p', report.note);
      renderText(card, 'small', `回報編號 ${report.id}`);
      const support = document.createElement('button');
      support.type = 'button';
      support.textContent = voted.has(report.id) ? `已附議 · ${report.votes}` : `+1 我也遇過 · ${report.votes}`;
      support.disabled = voted.has(report.id);
      const widget = document.createElement('div');
      const hint = document.createElement('p');
      hint.setAttribute('role', 'status');
      support.addEventListener('click', () => {
        if (supported.has(report.id)) return;
        support.disabled = true;
        void verify(widget, 'smoke_vote', token => {
          if (!token || supported.has(report.id) || voted.has(report.id)) return;
          supported.add(report.id);
          void (async () => {
            try {
              const result = await post(`/v1/reports/${report.id}/votes`, { token }) as { added: boolean };
              if (lifetime.signal.aborted) return;
              if (result.added) report.votes++;
              voted.add(report.id);
              support.textContent = `已附議 · ${report.votes}`;
              clearWidget();
              if (map) updateSmokeReports(map.map, reportGeoJSON());
              hint.textContent = result.added ? '附議成功' : '此網路已附議過這一筆。';
              void refresh();
            } catch (error) {
              if (lifetime.signal.aborted) return;
              clearWidget(); support.disabled = false;
              hint.textContent = error instanceof Error ? error.message : '附議未完成。';
            } finally { supported.delete(report.id); }
          })();
        }, message => { hint.textContent = message; support.disabled = false; });
      }, opts);
      card.append(support, widget, hint);
      detail.append(card);
    }
    expand(detail);
  }
  function officialDetails(properties: Record<string, unknown>, designated: boolean) {
    const detail = el('detail');
    clearWidget(); detail.replaceChildren(); detail.hidden = false;
    renderText(detail, 'h2', String(properties.name ?? '場所'));
    renderText(detail, 'p', designated ? '官方指定吸菸區 · 紅色方塊為位置示意' : '官方公告禁菸範圍');
    for (const key of ['category', 'description', 'address', 'hours', 'location']) {
      if (typeof properties[key] === 'string' && properties[key]) renderText(detail, 'p', properties[key]);
    }
    expand(detail);
  }
  function click(event: MapMouseEvent) {
    if (!map || pending) return;
    if (placement) { selectPosition(event.lngLat.lng, event.lngLat.lat); return; }
    if (!form.hidden) return;
    const { x, y } = event.point;
    const hitLayers = ['smoke-points', 'smoke-designated', 'smoke-banned'].filter(id => map!.map.getLayer(id));
    const hits = hitLayers.length ? map.map.queryRenderedFeatures([[x - 5, y - 5], [x + 5, y + 5]], { layers: hitLayers }) : [];
    const ids = new Set(hits.filter(f => f.layer.id === 'smoke-points').map(f => f.properties.id));
    if (ids.size) { reportDetails(reports.filter(report => ids.has(report.id))); return; }
    const designated = hits.find(f => f.layer.id === 'smoke-designated');
    if (designated) { officialDetails(designated.properties, true); return; }
    if (shown.heat) {
      const box = map.map;
      const nearby = reports.filter(report => box.project([report.lon, report.lat]).dist(event.point) <= 24);
      if (nearby.length) { reportDetails(nearby); return; }
    }
    const banned = hits.find(f => f.layer.id === 'smoke-banned');
    if (banned) officialDetails(banned.properties, false);
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!position || !challenge || challenge.action !== 'smoke_report' || pending) return;
    const body = new FormData(form), [lon, lat] = position;
    const token = challenge.token;
    pending = true; setDisabled(true); setFormStatus('正在送出…');
    void (async () => {
      try {
        const { id } = await post('/v1/reports', { id: reportId, lon, lat, token,
          kind: body.get('kind'), frequency: body.get('frequency'), observed: body.get('observed'),
          periods: body.getAll('period'), note: body.get('note') }) as { id: string };
        if (lifetime.signal.aborted) return;
        const report: Report = {
          id, lon, lat, kind: body.get('kind') as Report['kind'], frequency: body.get('frequency') as Report['frequency'],
          observed: String(body.get('observed')), periods: body.getAll('period').join(','),
          note: String(body.get('note')).trim(), votes: 0,
        };
        reports = [report, ...reports.filter(item => item.id !== id)];
        if (map) updateSmokeReports(map.map, reportGeoJSON());
        cancelReport();
        reportDetails([report]);
        await refresh();
        if (lifetime.signal.aborted) return;
        status('回報已公開。');
      } catch (error) {
        if (lifetime.signal.aborted) return;
        selectPosition(lon, lat);
        setFormStatus(error instanceof Error ? error.message : '回報未送出。');
      } finally { pending = false; }
    })();
  }, opts);
  for (const input of root.querySelectorAll<HTMLInputElement>('[data-layer]')) input.addEventListener('change', () => {
    shown[input.dataset.layer as keyof typeof shown] = input.checked; applyLayers();
  }, opts);
  el('start').addEventListener('click', () => { if (!pending) place(); }, opts);
  el('repin').addEventListener('click', () => { if (!pending) place(); }, opts);
  el('cancel').addEventListener('click', () => { if (!pending) cancelReport(); }, opts);
  el('refresh').addEventListener('click', () => void refresh(), opts);
  el('locate').addEventListener('click', () => {
    if (!navigator.geolocation) { status('此瀏覽器無法定位。'); return; }
    if (locationWatch !== undefined) navigator.geolocation.clearWatch(locationWatch);
    status('正在取得定位…');
    locationWatch = navigator.geolocation.watchPosition(p => {
      if (lifetime.signal.aborted || !map) return;
      const { longitude, latitude } = p.coords;
      const point: [number, number] = [longitude, latitude];
      if (!locationMarker) {
        const element = document.createElement('span');
        element.className = 'smoke-location-dot';
        element.setAttribute('aria-label', '目前位置');
        locationMarker = new Marker({ element, anchor: 'center' });
      }
      locationMarker.setLngLat(point).addTo(map.map);
      if (longitude >= 121.45 && longitude <= 121.68 && latitude >= 24.95 && latitude <= 25.22) {
        map.map.easeTo({ center: point, zoom: Math.max(map.map.getZoom(), 15), duration: 500 });
        status('藍點表示目前位置。');
      } else status('目前位置在臺北市地圖範圍外。');
    }, () => { if (!lifetime.signal.aborted) status('無法取得定位，請檢查定位權限。'); }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 12000 });
  }, opts);

  try {
    map = createMap({ container: shell.mapContainer, apiKey: import.meta.env.VITE_TOMTOM_API_KEY, onStatus: shell.setBasemapStatus });
    regions = createRegionLayer(map.map, { getPadding: shell.getPadding, getLabelObstacles: shell.getLabelObstacles,
      duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 450,
      getColor: () => '#808d9d', fillOpacity: .06, hoverOpacity: .08, selectedOpacity: .12, onSelect: () => {} });
    const install = () => {
      if (!map || lifetime.signal.aborted) return;
      addSmokeLayers(map.map, base, reportGeoJSON()); applyLayers(); shell.markMapReady();
    };
    map.map.on('style.load', install);
    if (map.map.isStyleLoaded()) install();
    map.map.on('click', click);
    void restoreRoute(routing?.current ?? { theme: 'smoke', ids: [county], query: '' });
    void refresh();
  } catch { shell.showInitializationError(() => location.reload()); }

  return { restoreRoute, get map() { return map?.map; }, destroy() {
    lifetime.abort(); clearWidget(); marker?.remove(); locationMarker?.remove();
    if (locationWatch !== undefined) navigator.geolocation?.clearWatch(locationWatch);
    nav.destroy(); regions?.destroy(); map?.destroy();
    shell.destroy(); root.classList.remove('smoke-page');
  } };
}
