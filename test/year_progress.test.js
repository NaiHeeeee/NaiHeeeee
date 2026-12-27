'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { calculateYearProgress, renderProgress, replaceProgress, updateReadmes } = require('../year_progress');

const START = '<!-- year progress start -->';
const END = '<!-- year progress end -->';
const NEW_YEAR = new Date('2026-12-31T16:00:00.000Z');
const DAY = 86_400_000;
const SCRIPT = require.resolve('../year_progress');
const EXPECTED = `⏳ Year progress { ${'▁'.repeat(30)} } 0.00 %\n\n` +
    '⏰ Updated on Friday, January 1, 2027 at 00:00:00 GMT+8';

test('北京时间元旦零点，年度、进度和时间戳同时切换', () => {
    const before = new Date(NEW_YEAR.getTime() - 1);
    const last = calculateYearProgress(before);
    assert.equal(last.year, 2026);
    assert.equal(last.next, NEW_YEAR.getTime());
    assert.equal(last.progress, (365 * DAY - 1) / (365 * DAY));
    assert.ok(renderProgress(before).startsWith(`⏳ Year progress { ${'█'.repeat(29)}▁ } 99.99 %\n`));
    assert.equal(calculateYearProgress(NEW_YEAR).year, 2027);
    assert.equal(calculateYearProgress(NEW_YEAR).progress, 0);
    assert.equal(renderProgress(NEW_YEAR), EXPECTED);
    assert.equal(calculateYearProgress(new Date('2027-01-01T00:00:00Z')).progress, 8 / (365 * 24));
});

test('不同的宿主时区得到完全相同的结果，导入模块不会自动写文件', () => {
    for (const TZ of ['UTC', 'Asia/Shanghai', 'America/Los_Angeles', 'Pacific/Kiritimati']) {
        const result = spawnSync(process.execPath, ['-e',
            "process.stdout.write(require(process.argv[1]).renderProgress(new Date(process.argv[2])))",
            SCRIPT, NEW_YEAR.toISOString(),
        ], { encoding: 'utf8', env: { ...process.env, TZ } });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, EXPECTED, TZ);
    }
});

for (const [year, days] of [[2000, 366], [2027, 365], [2028, 366], [2100, 365]]) {
    test(`${year} 年完整包含 ${days} 天，每一格按实际经过的时间填充`, () => {
        const start = Date.parse(`${year}-01-01T00:00:00+08:00`);
        const interval = calculateYearProgress(new Date(start));
        assert.equal(interval.start, start);
        assert.equal(interval.next - start, days * DAY);
        for (let i = 0; i < 30; i++) {
            const now = new Date(start + i * (days * DAY / 30));
            const bar = '█'.repeat(i) + '▁'.repeat(30 - i);
            assert.ok(renderProgress(now).startsWith(`⏳ Year progress { ${bar} } `));
        }
        assert.match(renderProgress(new Date(start + days * DAY / 2)), / 50\.00 %/);
        assert.equal(calculateYearProgress(new Date(interval.next)).progress, 0);
    });
}

test('闰日连续计入年度进度，保持百分比四舍五入', () => {
    const leap = new Date('2028-02-29T00:00:00+08:00');
    const march = new Date('2028-03-01T00:00:00+08:00');
    assert.equal(calculateYearProgress(leap).progress, 59 / 366);
    assert.equal(calculateYearProgress(march).progress, 60 / 366);
    assert.match(renderProgress(leap), / 16\.12 %/);
    assert.match(renderProgress(march), / 16\.39 %/);
});

test('非法输入直接报错', () => {
    for (const value of [new Date(NaN), null, '2027-01-01', Infinity]) {
        assert.throws(() => renderProgress(value), TypeError);
    }
});

for (const [text, reason, detail = reason] of [
    [`前言\n${END}`, '缺少起始标记'],
    [START, '缺少结束标记'],
    [END + START, '顺序错误'],
    [START + START + END, '标记重复', '重复起始标记'],
    [START + END + END, '标记重复', '重复结束标记'],
]) {
    test(`拒绝错误标记，${detail}`, () => {
        assert.throws(() => replaceProgress(text, EXPECTED, 'README.md'),
            new RegExp('README[.]md.*' + reason));
    });
}

async function fixture(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'year-progress-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const first = path.join(root, 'README.md');
    const second = path.join(root, 'template', 'README-eta.md');
    await fs.mkdir(path.dirname(second));
    const a = `\uFEFF前言\n${START}\n旧内容\n${END}\n尾部\n`;
    const b = `${START}\r\nold\r\n${END}\r\n模板原文`;
    await fs.writeFile(first, a);
    await fs.writeFile(second, b);
    return { root, first, second, a, b };
}

test('同步更新两份文件，保留 BOM、换行、标记外内容，重复运行跳过写入', async t => {
    const { root, first, second, a, b } = await fixture(t);
    assert.deepEqual(await updateReadmes(root, NEW_YEAR), { section: EXPECTED, updated: 2 });
    assert.equal(await fs.readFile(first, 'utf8'), a.replace('旧内容', EXPECTED));
    assert.equal(await fs.readFile(second, 'utf8'), b.replace('old', EXPECTED.replaceAll('\n', '\r\n')));
    const result = await updateReadmes(root, NEW_YEAR, { readFile: fs.readFile });
    assert.equal(result.updated, 0);
});

test('第二份文件缺失或标记无效，第一份保持原样', async t => {
    const { root, first, second, a } = await fixture(t);
    await fs.unlink(second);
    await assert.rejects(updateReadmes(root, NEW_YEAR), { code: 'ENOENT' });
    assert.equal(await fs.readFile(first, 'utf8'), a);
    await fs.writeFile(second, END);
    await assert.rejects(updateReadmes(root, NEW_YEAR), /README-eta\.md.*起始/);
    assert.equal(await fs.readFile(first, 'utf8'), a);
    assert.equal(await fs.readFile(second, 'utf8'), END);
});

test('第二份文件替换失败时回滚第一份，并清理临时文件', async t => {
    const { root, first, second, a, b } = await fixture(t);
    const io = {
        ...fs,
        async rename(from, to) {
            if (to === second) throw new Error('模拟写入失败');
            await fs.rename(from, to);
        },
    };
    await assert.rejects(updateReadmes(root, NEW_YEAR, io), /模拟写入失败/);
    assert.equal(await fs.readFile(first, 'utf8'), a);
    assert.equal(await fs.readFile(second, 'utf8'), b);
    assert.deepEqual((await fs.readdir(root)).sort(), ['README.md', 'template']);
    assert.deepEqual(await fs.readdir(path.dirname(second)), ['README-eta.md']);
});

test('CLI 按脚本目录定位文件，遇到错误返回非零状态', async t => {
    const { root, first, second, a } = await fixture(t);
    const copy = path.join(root, 'year_progress.js');
    await fs.copyFile(SCRIPT, copy);
    await fs.writeFile(second, '缺少标记');
    const result = spawnSync(process.execPath, [copy], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /README-eta\.md.*起始/);
    assert.equal(await fs.readFile(first, 'utf8'), a);
});
