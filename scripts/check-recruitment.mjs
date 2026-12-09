import { Store } from '../server/store.mjs';
import { collectRecruitment } from '../server/recruitment.mjs';
import { fileURLToPath } from 'node:url';

const store=new Store(fileURLToPath(new URL('../data/monitor.sqlite',import.meta.url)));
try {console.log(JSON.stringify(await collectRecruitment(store),null,2));}
catch(error){console.error(error.message);process.exitCode=1;}
finally{store.close();}
