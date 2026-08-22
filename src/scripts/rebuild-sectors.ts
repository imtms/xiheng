import 'dotenv/config'
import { rebuildManifestSectors } from '../services/repository.js'

console.log(JSON.stringify(await rebuildManifestSectors(), null, 2))
