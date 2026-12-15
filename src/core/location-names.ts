/** Location fields may contain a journey and an on-board note, rather than one POI. */
export function splitLocationNames(value: string, transport = false): string[] {
  const cleaned = value.replace(/[（(][^）)]*(?:火车上|列车上|车上|机上|航班途中|在途|途中|过夜)[^）)]*[）)]/g, '').replace(/(?:火车上|列车上|车上|途中|在途)$/, '').trim();
  const segments = cleaned.split(/\s*(?:→|➜|⟶|->|—>|—|–)\s*/);
  const names = segments.flatMap(segment => transport ? segment.split(/\s*(?:至|到)\s*|(?<=站|机场)\s*-\s*(?=.{2,}(?:站|机场))/) : [segment]);
  return names.map(name => name.trim()).filter(name => name.length >= 2 && !/^(?:火车|列车|飞机|车上|机上|途中|在途|夜车|火车上|列车上)$/.test(name));
}

export function activityHasPlace(location: string, title: string, name: string): boolean {
  return title === name || location === name || splitLocationNames(location, true).includes(name);
}

/** AMap needs an administrative city, never labels such as 南京/火车上. */
export function contextCities(value: string): string[] {
  return [...new Set(value.replace(/[（(][^）)]*[）)]/g, '').split(/\s*(?:\/|、|→|—|–|至|到|,|，|\+)\s*/).map(city => city.trim().replace(/(?:市区|城区)$/, '')).filter(city => city.length >= 2 && !/途中|车上|列车|火车|飞机|航班|过夜|交通|在途/.test(city)))];
}
