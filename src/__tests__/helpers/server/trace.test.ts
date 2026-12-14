import { buildHierarchy, missingParentSpans } from '@/helpers/server/trace';

describe('buildHierarchy', () => {
  it('returns null for an empty array', () => {
    expect(buildHierarchy([])).toBeNull();
  });

  it('returns a single root span with no children', () => {
    const data = [{ SpanId: 'root', ParentSpanId: '', name: 'root-span' }];
    const result = buildHierarchy(data) as any;
    expect(result).not.toBeNull();
    expect(result.SpanId).toBe('root');
    expect(result.children).toHaveLength(0);
  });

  it('builds a parent-child hierarchy', () => {
    const data = [
      { SpanId: 'root', ParentSpanId: '' },
      { SpanId: 'child1', ParentSpanId: 'root' },
      { SpanId: 'child2', ParentSpanId: 'root' },
    ];
    const result = buildHierarchy(data) as any;
    expect(result.SpanId).toBe('root');
    expect(result.children).toHaveLength(2);
    const childIds = result.children.map((c: any) => c.SpanId);
    expect(childIds).toContain('child1');
    expect(childIds).toContain('child2');
  });

  it('builds a multi-level hierarchy', () => {
    const data = [
      { SpanId: 'root', ParentSpanId: '' },
      { SpanId: 'child', ParentSpanId: 'root' },
      { SpanId: 'grandchild', ParentSpanId: 'child' },
    ];
    const result = buildHierarchy(data) as any;
    expect(result.SpanId).toBe('root');
    expect(result.children[0].SpanId).toBe('child');
    expect(result.children[0].children[0].SpanId).toBe('grandchild');
  });

  it('preserves span properties in the hierarchy', () => {
    const data = [
      { SpanId: 'root', ParentSpanId: '', Duration: 100, ServiceName: 'api' },
      { SpanId: 'child', ParentSpanId: 'root', Duration: 50, ServiceName: 'db' },
    ];
    const result = buildHierarchy(data) as any;
    expect(result.Duration).toBe(100);
    expect(result.children[0].Duration).toBe(50);
  });

  it('handles spans with unknown parents gracefully', () => {
    const data = [
      { SpanId: 'root', ParentSpanId: '' },
      { SpanId: 'orphan', ParentSpanId: 'nonexistent-parent' },
    ];
    const result = buildHierarchy(data) as any;
    expect(result.SpanId).toBe('root');
    // The orphan is kept under the root rather than dropped from the tree.
    expect(result.children.map((child: any) => child.SpanId)).toEqual(['orphan']);
  });

  it('keeps a span whose parent is missing when another span is a real root', () => {
    const data = [
      { SpanId: 'subagent-root', ParentSpanId: '', Timestamp: '2026-01-01T00:00:00.000Z' },
      { SpanId: 'tool', ParentSpanId: 'session-root', Timestamp: '2026-01-01T00:00:05.000Z' },
      { SpanId: 'nested', ParentSpanId: 'tool', Timestamp: '2026-01-01T00:00:06.000Z' },
    ];
    const result = buildHierarchy(data) as any;
    expect(result.SpanId).toBe('subagent-root');
    expect(result.children[0].SpanId).toBe('tool');
    expect(result.children[0].children[0].SpanId).toBe('nested');
  });

  it('attaches a span written twice under one SpanId only once, keeping the longer row', () => {
    const data = [
      { SpanId: 'root', ParentSpanId: '', Duration: 0, SpanName: 'start' },
      { SpanId: 'child', ParentSpanId: 'root' },
      { SpanId: 'root', ParentSpanId: '', Duration: 500, SpanName: 'end' },
    ];
    const result = buildHierarchy(data) as any;
    expect(result.SpanName).toBe('end');
    expect(result.children).toHaveLength(1);
  });

  it('identifies root by empty ParentSpanId', () => {
    const data = [
      { SpanId: 'child', ParentSpanId: 'root' },
      { SpanId: 'root', ParentSpanId: '' },
    ];
    const result = buildHierarchy(data) as any;
    expect(result.SpanId).toBe('root');
  });

  it('promotes orphan tops when the true root is missing', () => {
    const data = [
      { SpanId: 'a', ParentSpanId: 'missing', Timestamp: '2026-01-01T00:00:02.000Z' },
      { SpanId: 'b', ParentSpanId: 'missing', Timestamp: '2026-01-01T00:00:01.000Z' },
      { SpanId: 'c', ParentSpanId: 'a', Timestamp: '2026-01-01T00:00:03.000Z' },
    ];
    const result = buildHierarchy(data) as any;
    expect(result.SpanId).toBe('b');
    expect(result.children.map((child: any) => child.SpanId)).toEqual(['a']);
    expect(result.children[0].children.map((child: any) => child.SpanId)).toEqual(['c']);
  });

  it('treats all-zero parent ids as roots', () => {
    const data = [
      { SpanId: 'root', ParentSpanId: '0000000000000000' },
      { SpanId: 'child', ParentSpanId: 'root' },
    ];
    const result = buildHierarchy(data) as any;
    expect(result.SpanId).toBe('root');
    expect(result.children).toHaveLength(1);
  });

  it('returns null when every item is missing a SpanId', () => {
    const data = [{ ParentSpanId: '' }, { ParentSpanId: 'root' }];
    expect(buildHierarchy(data)).toBeNull();
  });

  it('skips items missing a SpanId while still building the hierarchy for valid items', () => {
    const data = [
      { SpanId: 'root', ParentSpanId: '' },
      { ParentSpanId: 'root' },
    ];
    const result = buildHierarchy(data) as any;
    expect(result.SpanId).toBe('root');
    expect(result.children).toHaveLength(0);
  });

  it('returns null when every span forms a cycle with no root or orphan top', () => {
    const data = [
      { SpanId: 'a', ParentSpanId: 'b' },
      { SpanId: 'b', ParentSpanId: 'a' },
    ];
    expect(buildHierarchy(data)).toBeNull();
  });
});

describe('missingParentSpans', () => {
  it('lists parents that spans point at but that are not among the rows', () => {
    const data = [
      { SpanId: 'a', ParentSpanId: 'session-root' },
      { SpanId: 'b', ParentSpanId: 'session-root' },
      { SpanId: 'c', ParentSpanId: 'a' },
      { SpanId: 'd', ParentSpanId: 'other' },
      { SpanId: 'r', ParentSpanId: '' },
      { SpanId: 'z', ParentSpanId: '0000000000000000' },
    ];
    expect(missingParentSpans(data)).toEqual([
      { spanId: 'session-root', children: 2 },
      { spanId: 'other', children: 1 },
    ]);
  });

  it('is empty for a complete trace and for bad input', () => {
    expect(missingParentSpans([{ SpanId: 'r', ParentSpanId: '' }, { SpanId: 'c', ParentSpanId: 'r' }])).toEqual([]);
    expect(missingParentSpans(null as any)).toEqual([]);
  });
});
