// What someone can say is wrong on My profile. Apart from my-profile.ts, so the browser can use it too.

export const WRONG = {
  DETAILS: { label: "My name, email, job, office or manager", title: "My details are wrong", category: "ACCOUNT" },
  DEVICE: { label: "My laptop or another device", title: "My device list is wrong", category: "HARDWARE" },
  APPS: { label: "My apps", title: "My app list is wrong", category: "ACCESS" },
} as const;
export type WrongAbout = keyof typeof WRONG;
export const WRONG_MAX = 500;
