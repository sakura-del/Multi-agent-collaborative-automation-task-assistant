import type { MessageSchema } from "../zh-CN";
import common from "./common";
import publicMessages from "./public";
import tasks from "./tasks";
import knowledge from "./knowledge";
import research from "./research";
import settings from "./settings";

const en = {
  common,
  public: publicMessages,
  tasks,
  knowledge,
  research,
  settings,
} satisfies MessageSchema;

export default en;
