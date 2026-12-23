// Removes users/orders created by browser E2E runs (emails @twiggy-test.local).
import { cleanupTestUsers } from "../integration/helpers.js";
import { getPrisma } from "../../src/db.js";
await cleanupTestUsers();
await getPrisma().$disconnect();
console.log("e2e cleanup done");
