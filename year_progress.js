'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const FILES = ['README.md', 'template/README-eta.md'];
const START = '<!-- year progress start -->';
const END = '<!-- year progress end -->';
const WIDTH = 30;
const TIME_ZONE = 'Asia/Shanghai';
const yearFormat = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE, year: 'numeric',
});
const updatedFormat = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE, dateStyle: 'full', timeStyle: 'long', hourCycle: 'h23',
});

// 北京时间元旦零点。显式指定偏移，避免依赖运行机器的本地时区。
function yearStart(year) {
    return Date.parse(`${year}-01-01T00:00:00+08:00`);
}

function calculateYearProgress(now = new Date()) {
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
        throw new TypeError('需要有效的 Date 对象');
    }

    const year = Number(yearFormat.format(now));
    const start = yearStart(year);
    const next = yearStart(year + 1);
    const time = now.getTime();
    // 半开区间 [本年元旦, 次年元旦)，分母自动包含闰日和最后一秒。
    if (!(start <= time && time < next)) {
        throw new RangeError('无法确定该日期所在的北京时间年度区间');
    }
    return { year, start, next, progress: (time - start) / (next - start) };
}

function renderProgress(now = new Date()) {
    const { progress } = calculateYearProgress(now);
    const filled = Math.floor(progress * WIDTH);
    const bar = '█'.repeat(filled) + '▁'.repeat(WIDTH - filled);
    // 保留原有的两位小数四舍五入，但跨年前不提前显示 100.00 %。
    const percent = Math.min(99.99, progress * 100).toFixed(2);
    return `⏳ Year progress { ${bar} } ${percent} %\n\n⏰ Updated on ${updatedFormat.format(now)}`;
}

function replaceProgress(content, section, filename) {
    const start = content.indexOf(START);
    const end = content.indexOf(END);
    if (start === -1 || end === -1) {
        throw new Error(`${filename} 缺少${start === -1 ? '起始' : '结束'}标记`);
    }
    if (start !== content.lastIndexOf(START) || end !== content.lastIndexOf(END)) {
        throw new Error(`${filename} 的年度进度标记重复`);
    }
    if (start >= end) {
        throw new Error(`${filename} 的年度进度标记顺序错误`);
    }

    const from = start + START.length;
    const eol = content.slice(from).match(/\r?\n/)?.[0] ?? '\n';
    return content.slice(0, from) + eol + section.replaceAll('\n', eol) + eol + content.slice(end);
}

// 临时文件与目标在同一目录，避免写入中途失败截断原文件。
async function writeFileSafely(file, content, io) {
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
        await io.writeFile(temp, content, { encoding: 'utf8', flag: 'wx' });
        await io.rename(temp, file);
    } catch (error) {
        if (error.code !== 'EEXIST') await io.rm(temp, { force: true });
        throw error;
    }
}

async function updateReadmes(root = __dirname, now = new Date(), io = fs) {
    const section = renderProgress(now);
    const changes = [];
    for (const name of FILES) {
        const file = path.join(root, name);
        const before = await io.readFile(file, 'utf8');
        const after = replaceProgress(before, section, name);
        if (after !== before) changes.push({ file, before, after });
    }

    const written = [];
    try {
        for (const change of changes) {
            await writeFileSafely(change.file, change.after, io);
            written.push(change);
        }
    } catch (error) {
        // 两个文件不能一次性改名。第二份写入失败时，恢复已更新的第一份。
        for (const change of written.reverse()) {
            try {
                await writeFileSafely(change.file, change.before, io);
            } catch (rollbackError) {
                throw new AggregateError([error, rollbackError], `更新失败且无法恢复 ${change.file}`);
            }
        }
        throw error;
    }
    return { section, updated: written.length };
}

if (require.main === module) {
    updateReadmes()
        .then(({ section, updated }) => console.log(`已更新 ${updated} 个文件\n${section}`))
        .catch(error => {
            console.error('年度进度更新失败', error);
            process.exitCode = 1;
        });
}

module.exports = { calculateYearProgress, renderProgress, replaceProgress, updateReadmes };
