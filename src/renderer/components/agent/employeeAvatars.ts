export const EMPLOYEE_AVATAR_PATHS = Array.from(
  { length: 11 },
  (_, index) => `employee-avatars/employee-${String(index + 1).padStart(2, '0')}.webp`,
);
