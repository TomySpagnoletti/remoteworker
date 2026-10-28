export const SECTIONS = [
  { key: "projects", href: "/", sections: ["/projects", "/deleted"] },
  { key: "backups", href: "/backups", sections: ["/backups"] },
  { key: "automations", href: "/automations", sections: ["/automations"] },
] as const

export type Section = (typeof SECTIONS)[number]
