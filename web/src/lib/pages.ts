import { Activity, Clock3, FileClock, Folder, HardDrive, KeyRound, Laptop, Link2, ShieldCheck, SlidersHorizontal, Trash2, Upload, Users, UsersRound, Vault, type LucideIcon } from "lucide-react";

export interface Page { href: string; name: string; about: string; icon: LucideIcon; key?: string }

export const GROUPS: { name: string; pages: Page[] }[] = [
  { name: "Vault", pages: [
    { href: "/home", name: "Overview", about: "Your vault at a glance", icon: Vault, key: "h" },
    { href: "/drive", name: "Files", about: "All folders and files", icon: Folder, key: "f" },
    { href: "/recent", name: "Recent", about: "Changed or opened lately", icon: Clock3, key: "r" },
    { href: "/upload", name: "Upload", about: "Encrypt and upload files", icon: Upload, key: "u" },
  ] },
  { name: "Sharing", pages: [
    { href: "/shared", name: "Shared with me", about: "What others opened for you", icon: Users, key: "s" },
    { href: "/links", name: "Links", about: "Links you gave out", icon: Link2, key: "l" },
    { href: "/access", name: "Access", about: "Who can open what, and whose keys you compared", icon: UsersRound, key: "a" },
  ] },
  { name: "Upkeep", pages: [
    { href: "/versions", name: "Versions", about: "Earlier states of your files", icon: FileClock, key: "v" },
    { href: "/storage", name: "Storage", about: "What takes up space", icon: HardDrive, key: "o" },
    { href: "/trash", name: "Trash", about: "Restore or delete for good", icon: Trash2, key: "t" },
    { href: "/activity", name: "Activity", about: "The log of everything, checked here", icon: Activity, key: "y" },
  ] },
  { name: "Account", pages: [
    { href: "/security", name: "Security", about: "Fingerprint, password and second factor", icon: ShieldCheck, key: "c" },
    { href: "/recovery", name: "Recovery", about: "Your recovery key and codes", icon: KeyRound, key: "k" },
    { href: "/devices", name: "Devices", about: "Where you are signed in", icon: Laptop, key: "d" },
    { href: "/settings", name: "Settings", about: "Appearance and automatic lock", icon: SlidersHorizontal, key: "," },
  ] },
];
export const PAGES = GROUPS.flatMap((g) => g.pages);
