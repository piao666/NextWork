/**
 * Chinese city token list shared between the main process (clarify gate) and
 * the renderer (engine-handoff prompt composition). Single source of truth —
 * the renderer cannot import from src/main, so the list lives in shared.
 *
 * Used to decide whether a weather-style prompt already names a city, and to
 * extract the named city for follow-up prompts. Keep the list Chinese-major
 * cities + SARs; extend as users hit misses.
 */

export const CITY_TOKENS = [
  '北京', '上海', '天津', '重庆', '广州', '深圳', '杭州', '南京', '成都', '武汉',
  '西安', '郑州', '长沙', '青岛', '大连', '厦门', '苏州', '无锡', '宁波', '合肥',
  '福州', '昆明', '贵阳', '兰州', '西宁', '南宁', '海口', '石家庄', '太原', '沈阳',
  '长春', '哈尔滨', '济南', '南昌', '乌鲁木齐', '拉萨', '呼和浩特', '银川', '香港',
  '澳门', '台北', '佛山', '东莞', '珠海', '温州', '绍兴', '嘉兴', '泉州', '洛阳',
  '徐州', '烟台', '威海', '南通', '常州', '扬州', '保定', '邯郸', '大同',
] as const;

export function containsCityToken(text: string): boolean {
  return CITY_TOKENS.some(city => text.includes(city));
}

/** The first city named in the text, or null — used to personalize acks and handoff prompts. */
export function findCityToken(text: string): string | null {
  return CITY_TOKENS.find(city => text.includes(city)) ?? null;
}
