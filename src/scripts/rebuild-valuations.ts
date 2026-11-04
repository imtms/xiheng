import 'dotenv/config'
import { rebuildManifestValuations } from '../services/repository.js'

console.log(JSON.stringify(await rebuildManifestValuations(), null, 2))
