import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const [archivePath, sourceRef = 'HEAD', ...extra] = process.argv.slice(2)
if (!archivePath || extra.length) {
  console.error('Usage: node scripts/create-release-tag.mjs <npm-pack.tgz> [source-ref]')
  process.exit(1)
}

const archive = resolve(archivePath)
const root = resolve(import.meta.dirname, '..')
const maxBuffer = 16 * 1024 * 1024
const git = (args, options) => execFileSync('git', args, { cwd: root, maxBuffer, ...options })
const gitText = (args, options) => git(args, options).toString().trim()
const readArchive = path => execFileSync('tar', ['-xOzf', archive, '--', `package/${path}`], { maxBuffer })
const source = gitText(['rev-parse', '--verify', '--end-of-options', `${sourceRef}^{commit}`])

function assertPackedFile(target, sourcePath = target) {
  const original = git(['show', `${source}:${sourcePath}`])
  if (!original.equals(readArchive(target))) throw new Error(`Packed file differs from ${sourcePath} in ${source}: ${target}`)
}

for (const file of ['package.json', 'mek.js', 'client.js', 'office.js', 'cordis.patch.yml']) assertPackedFile(file)
const { name, version } = JSON.parse(readArchive('package.json'))
if (name !== 'dsh-mek-bot' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error('Expected a versioned dsh-mek-bot release archive.')
}
const tag = `mek-v${version}`
if (gitText(['tag', '--list', tag])) throw new Error(`Tag ${tag} already exists.`)

const files = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8', maxBuffer }).split('\n')
if (files.some(file => /^package\/node_modules\/dsh-mek-bot-timeline(?:\/|$)/.test(file))) {
  throw new Error('The archive still bundles MEK Timeline.')
}
git(['tag', '-a', tag, source, '-m', `dsh-mek-bot ${version} stable`])
console.log(`${tag} ${source}\ngithub:MakeEpoch/dsh-mek-bot#${tag}`)
