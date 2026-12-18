export const SEND_RATE_LIMITS = {
  globalHourlyHard: 120,
  globalHourlySoft: 120,
  globalMinuteBurst: 10,
  accountHourly: 80,
  domainHourly: 20,
  minimumAverageIntervalSeconds: 30,
  jitterMinSeconds: 20,
  jitterMaxSeconds: 40,
} as const;
