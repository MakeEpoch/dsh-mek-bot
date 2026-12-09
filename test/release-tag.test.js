import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

test('a release tag points to the verified source commit and the archive omits MEK Timeline', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'mek-release-tag-test-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const repo = join(scratch, 'repo')
  const packed = join(scratch, 'packed')
  const archive = join(scratch, 'dsh-mek-bot-1.2.3.tgz')
  const script = join(repo, 'scripts/create-release-tag.mjs')
  const dependency = 'node_modules/dsh-mek-bot-timeline'
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
  const write = (root, path, contents) => {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, contents)
  }
  const pack = () => execFileSync('tar', ['-czf', archive, '-C', packed, 'package'])
  const createTag = () => spawnSync(process.execPath, [script, archive], { cwd: repo, encoding: 'utf8' })

  mkdirSync(dirname(script), { recursive: true })
  copyFileSync(new URL('../scripts/create-release-tag.mjs', import.meta.url), script)
  write(repo, 'package.json', '{"name":"dsh-mek-bot","version":"1.2.3"}\n')
  for (const file of ['mek.js', 'client.js', 'office.js', 'cordis.patch.yml', 'package.json']) {
    if (file !== 'package.json') write(repo, file, `${file}\n`)
    mkdirSync(join(packed, 'package'), { recursive: true })
    copyFileSync(join(repo, file), join(packed, 'package', file))
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Release fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'tag.gpgSign', 'false')
  git('add', '.')
  git('commit', '-qm', 'Release source')
  const source = git('rev-parse', 'HEAD')

  write(packed, 'package/client.js', 'stale client\n')
  pack()
  const stale = createTag()
  assert.notEqual(stale.status, 0)
  assert.match(stale.stderr, /Packed file differs from client\.js/)
  assert.equal(git('tag', '--list'), '')

  copyFileSync(join(repo, 'client.js'), join(packed, 'package/client.js'))
  write(packed, `package/${dependency}/host.js`, 'old timeline host bundle\n')
  pack()
  assert.match(createTag().stderr, /still bundles MEK Timeline/)
  assert.equal(git('tag', '--list'), '')

  rmSync(join(packed, 'package', 'node_modules'), { recursive: true })
  pack()
  const created = createTag()
  assert.equal(created.status, 0, created.stderr)
  assert.match(created.stdout, /github:MakeEpoch\/dsh-mek-bot#mek-v1\.2\.3/)
  assert.equal(git('rev-parse', 'mek-v1.2.3^{}'), source)
  assert.equal(git('rev-parse', 'HEAD'), source)
  assert.equal(git('status', '--porcelain'), '')
  assert.match(createTag().stderr, /Tag mek-v1\.2\.3 already exists/)
})
