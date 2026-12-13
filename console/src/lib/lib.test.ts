import { describe, expect, it } from 'vitest';
import { cli, quote, rel } from './cli';
import { ago, bytes, ms, plural } from './format';
import { withSlugs } from './projects';

describe('Copy as CLI text', () => {
  it('quotes only what the shell would split', () => {
    expect(cli(['params', 'set', 'wind=8', '--project', '/a/b'])).toBe('daedala params set wind=8 --project /a/b');
    expect(cli(['params', 'set', 'name=two words'])).toBe("daedala params set 'name=two words'");
    expect(quote("it's")).toBe(`'it'\\''s'`);
    expect(cli(['describe', 'noise'], { cwd: '/p/my project' })).toBe("cd '/p/my project' && daedala describe noise");
    expect(cli(['cook', 'x.ts', '--json'])).toBe('daedala cook x.ts');
    expect(rel('/p', '/p/scenes/a.ts')).toBe('scenes/a.ts');
  });
});

describe('formatting', () => {
  it('sizes, times and counts read plainly', () => {
    expect(bytes(156)).toBe('156 B'); expect(bytes(838_000)).toBe('838 kB'); expect(bytes(1_500_000)).toBe('1.5 MB'); expect(bytes(null)).toBe('–');
    expect(ms(6.1)).toBe('6.1 ms'); expect(ms(1250)).toBe('1.25 s'); expect(ms(125_000)).toBe('2 min 5 s');
    expect(ago(Date.now() - 90_000)).toBe('2 min ago'); expect(ago(null)).toBe('never');
    expect(plural(1, 'entry', 'entries')).toBe('1 entry'); expect(plural(3, 'entry', 'entries')).toBe('3 entries');
  });
});

describe('project slugs', () => {
  it('a name two projects share gets a suffix from the folder', () => {
    const s = withSlugs([{ dir: '/a/city', name: 'city' }, { dir: '/b/city', name: 'city' }, { dir: '/c/cove', name: 'cove' }] as never);
    expect(s[2].slug).toBe('cove');
    expect(s[0].slug).not.toBe(s[1].slug);
    expect(s[0].slug.startsWith('city--')).toBe(true);
  });
});
