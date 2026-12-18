import type { ReactNode } from "react";

import { grid } from "./grid";
import { spark } from "./spark";
import { plug } from "./plug";
import { clock } from "./clock";
import { brain } from "./brain";
import { pulse } from "./pulse";
import { cart } from "./cart";
import { film } from "./film";
import { server } from "./server";
import { doc } from "./doc";
import { play } from "./play";
import { run } from "./run";
import { wait } from "./wait";
import { ok } from "./ok";
import { edit } from "./edit";
import { bolt } from "./bolt";
import { check } from "./check";
import { x } from "./x";
import { stop } from "./stop";
import { plus } from "./plus";
import { chevron } from "./chevron";
import { dots } from "./dots";
import { dotsVertical } from "./dotsVertical";
import { file } from "./file";
import { shield } from "./shield";
import { user } from "./user";
import { search } from "./search";
import { gear } from "./gear";
import { bot } from "./bot";
import { flow } from "./flow";
import { compass } from "./compass";
import { code } from "./code";
import { flask } from "./flask";
import { dollar } from "./dollar";
import { branch } from "./branch";
import { pause } from "./pause";
import { retry } from "./retry";
import { checkpoint } from "./checkpoint";
import { moon } from "./moon";
import { sun } from "./sun";
import { coffee } from "./coffee";
import { link } from "./link";
import { external } from "./external";
import { copy } from "./copy";
import { warn } from "./warn";
import { arrow } from "./arrow";
import { butlerSign } from "./butlerSign";
import { pin } from "./pin";
import { paperclip } from "./paperclip";
import { mic } from "./mic";
import { trash } from "./trash";
import { expand } from "./expand";
import { collapse } from "./collapse";
import { help } from "./help";
import { chat } from "./chat";
import { bell } from "./bell";
import { atom } from "./atom";
import { bug } from "./bug";
import { lock } from "./lock";
import { terminal } from "./terminal";
import { pen } from "./pen";
import { book } from "./book";
import { layout } from "./layout";
import { stack } from "./stack";
import { sparkles } from "./sparkles";
import { menu } from "./menu";
import { filter } from "./filter";
import { upgrade } from "./upgrade";
import { github } from "./github";
import { gitlab } from "./gitlab";
import { jira } from "./jira";
import { bluecode } from "./bluecode";
import { claude } from "./claude";
import { openai } from "./openai";
import { opencode } from "./opencode";
import { globe } from "./globe";
import { building } from "./building";
import { users } from "./users";
import { refresh } from "./refresh";
import { graph } from "./graph";
import { cog } from "./cog";
import { shieldCheck } from "./shieldCheck";
import { knowledge } from "./knowledge";
import { portfolio } from "./portfolio";
import { tasks } from "./tasks";
import { dashboard } from "./dashboard";
import { folder } from "./folder";
import { image } from "./image";
import { arrowLeft } from "./arrowLeft";
import { arrowUp } from "./arrowUp";
import { arrowDown } from "./arrowDown";
import { list } from "./list";
import { scissors } from "./scissors";
import { clipboard } from "./clipboard";
import { skip } from "./skip";

/** Every glyph available in the dashboard icon set. */
export const iconNames = [
  "grid",
  "spark",
  "plug",
  "clock",
  "brain",
  "pulse",
  "cart",
  "film",
  "server",
  "doc",
  "play",
  "run",
  "wait",
  "ok",
  "edit",
  "bolt",
  "check",
  "x",
  "stop",
  "plus",
  "chevron",
  "dots",
  "dotsVertical",
  "file",
  "shield",
  "user",
  "search",
  "gear",
  "bot",
  "flow",
  "compass",
  "code",
  "flask",
  "dollar",
  "branch",
  "pause",
  "retry",
  "checkpoint",
  "moon",
  "sun",
  "coffee",
  "link",
  "external",
  "copy",
  "warn",
  "arrow",
  "butlerSign",
  "pin",
  "paperclip",
  "mic",
  "trash",
  "expand",
  "collapse",
  "help",
  "chat",
  "bell",
  "atom",
  "bug",
  "lock",
  "terminal",
  "pen",
  "book",
  "layout",
  "stack",
  "sparkles",
  "menu",
  "filter",
  "upgrade",
  "github",
  "gitlab",
  "jira",
  "claude",
  "bluecode",
  "openai",
  "opencode",
  "globe",
  "building",
  "users",
  "refresh",
  "graph",
  "cog",
  "shieldCheck",
  "knowledge",
  "portfolio",
  "tasks",
  "dashboard",
  "folder",
  "image",
  "arrowLeft",
  "arrowUp",
  "arrowDown",
  "list",
  "scissors",
  "clipboard",
  "skip",
] as const;

export type IconName = (typeof iconNames)[number];

/** Inner SVG markup for each glyph, keyed by name. */
export const paths: Record<IconName, ReactNode> = {
  grid,
  spark,
  plug,
  clock,
  brain,
  pulse,
  cart,
  film,
  server,
  doc,
  play,
  run,
  wait,
  ok,
  edit,
  bolt,
  check,
  x,
  stop,
  plus,
  chevron,
  dots,
  dotsVertical,
  file,
  shield,
  user,
  search,
  gear,
  bot,
  flow,
  compass,
  code,
  flask,
  dollar,
  branch,
  pause,
  retry,
  checkpoint,
  moon,
  sun,
  coffee,
  link,
  external,
  copy,
  warn,
  arrow,
  butlerSign,
  pin,
  paperclip,
  mic,
  trash,
  expand,
  collapse,
  help,
  chat,
  bell,
  atom,
  bug,
  lock,
  terminal,
  pen,
  book,
  layout,
  stack,
  sparkles,
  menu,
  filter,
  upgrade,
  github,
  gitlab,
  jira,
  claude,
  bluecode,
  openai,
  opencode,
  globe,
  building,
  users,
  dashboard,
  folder,
  image,
  tasks,
  portfolio,
  knowledge,
  shieldCheck,
  cog,
  graph,
  refresh,
  arrowLeft,
  arrowUp,
  arrowDown,
  list,
  scissors,
  clipboard,
  skip,
};
