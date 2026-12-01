import type { GeoJSONSource, Map } from 'maplibre-gl';
import type { FeatureCollection, Point } from 'geojson';

export const layerIds = {
  banned: ['smoke-banned', 'smoke-banned-edge'],
  designated: ['smoke-designated', 'smoke-designated-edge'],
  heat: ['smoke-heat'],
  points: ['smoke-points'],
};
export const empty: FeatureCollection = { type: 'FeatureCollection', features: [] };

export function addSmokeLayers(map: Map, base: string, reports: FeatureCollection<Point>) {
  if (map.getSource('smoke-reports')) return;
  map.addSource('smoke-banned', { type: 'geojson', data: base + 'banned.geojson' });
  map.addSource('smoke-designated', { type: 'geojson', data: base + 'designated.geojson' });
  map.addSource('smoke-reports', { type: 'geojson', data: reports });
  const before = map.getStyle().layers.find(layer => layer.type === 'symbol')?.id;
  map.addLayer({ id: 'smoke-banned', source: 'smoke-banned', type: 'fill', paint: { 'fill-color': '#20a361', 'fill-opacity': .26 } }, before);
  map.addLayer({ id: 'smoke-banned-edge', source: 'smoke-banned', type: 'line', paint: { 'line-color': '#117446', 'line-opacity': .8, 'line-width': 1 } }, before);
  map.addLayer({ id: 'smoke-heat', source: 'smoke-reports', type: 'heatmap', paint: {
    'heatmap-weight': ['get', 'weight'],
    'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 10, 15, 14, 24, 18, 42],
    'heatmap-intensity': .12,
    'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(255,221,64,0)', .025, 'rgba(255,221,64,.55)',
      .15, '#ffda45', .28, '#ffad25', .48, '#ff7c24', .75, '#e73526', 1, '#b90c1a'],
    'heatmap-opacity': .78,
  } }, before);
  map.addLayer({ id: 'smoke-designated', source: 'smoke-designated', type: 'fill', paint: { 'fill-color': '#d1172c', 'fill-opacity': .53 } }, before);
  map.addLayer({ id: 'smoke-designated-edge', source: 'smoke-designated', type: 'line', paint: { 'line-color': '#9f1322', 'line-width': 1.25 } }, before);
  map.addLayer({ id: 'smoke-points', source: 'smoke-reports', type: 'circle', paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 3.5, 16, 7],
    'circle-color': '#292c46', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.3,
  } }, before);
}

export function updateSmokeReports(map: Map, reports: FeatureCollection<Point>) {
  map.getSource<GeoJSONSource>('smoke-reports')?.setData(reports);
}
