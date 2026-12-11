import { defineModule } from "../types";

/** Sheet cutting (Polywood): the licence and database objects of the sheet products. It has no pages. */
export default defineModule({
  id: "polywood",
  name: "Polywood",
  version: "1.0.0",
  depends: ["core", "inventory", "sales"],
  permissions: [],
  matrix: [],
  menus: [],
  routes: [],
  links: [],
  aiTools: [],
  settings: [],
});
