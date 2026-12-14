// js-tiktoken uses WASM + TextEncoder which is not available in jsdom
jest.mock('js-tiktoken', () => ({
  encodingForModel: jest.fn((model: string) => {
    if (model === 'not-a-real-model-xyz') throw new Error(`Unknown model: ${model}`);
    return {
      // Approximate: 1 token per 4 chars
      encode: (text: string) => Array.from({ length: Math.ceil(text.length / 4) }),
    };
  }),
}));

import Shield360Helper from '@/helpers/server/shield360';

describe('Shield360Helper', () => {
  describe('PROMPT_TOKEN_FACTOR', () => {
    it('is 1000', () => {
      expect(Shield360Helper.PROMPT_TOKEN_FACTOR).toBe(1000);
    });
  });

  describe('openaiTokens', () => {
    it('returns token count for a simple string with a known model', () => {
      const count = Shield360Helper.openaiTokens('Hello, world!', 'gpt-3.5-turbo');
      expect(typeof count).toBe('number');
      expect(count).toBeGreaterThan(0);
    });

    it('returns more tokens for longer text', () => {
      const short = Shield360Helper.openaiTokens('Hi', 'gpt-3.5-turbo');
      const long = Shield360Helper.openaiTokens(
        'This is a much longer sentence with many more words.',
        'gpt-3.5-turbo'
      );
      expect(long).toBeGreaterThan(short);
    });

    it('throws for an unknown model', () => {
      expect(() =>
        Shield360Helper.openaiTokens('hello', 'not-a-real-model-xyz')
      ).toThrow();
    });
  });

  describe('generalTokens', () => {
    it('returns a positive integer for non-empty text', () => {
      const count = Shield360Helper.generalTokens('Hello, world!');
      expect(typeof count).toBe('number');
      expect(count).toBeGreaterThan(0);
    });

    it('returns 0 or small number for empty string', () => {
      const count = Shield360Helper.generalTokens('');
      expect(count).toBeGreaterThanOrEqual(0);
    });
  });

  describe('getChatModelCost', () => {
    beforeEach(() => {
      Shield360Helper.pricingInfo = {
        chat: {
          'gpt-4': { promptPrice: 0.03, completionPrice: 0.06 },
        },
      };
    });

    it('calculates cost correctly', () => {
      // 100 prompt tokens, 50 completion tokens with gpt-4 pricing
      const cost = Shield360Helper.getChatModelCost('gpt-4', 100, 50);
      // (100/1000)*0.03 + (50/1000)*0.06 = 0.003 + 0.003 = 0.006
      expect(parseFloat(cost)).toBeCloseTo(0.006, 5);
    });

    it('returns "0" when model is not in pricing info', () => {
      const cost = Shield360Helper.getChatModelCost('unknown-model', 100, 50);
      expect(cost).toBe('0');
    });

    it('returns "0" when pricingInfo is null', () => {
      Shield360Helper.pricingInfo = null;
      const cost = Shield360Helper.getChatModelCost('gpt-4', 100, 50);
      expect(cost).toBe('0');
    });

    describe('cache-aware pricing', () => {
      beforeEach(() => {
        Shield360Helper.pricingInfo = {
          chat: {
            'claude-cache': {
              promptPrice: 0.003,
              completionPrice: 0.015,
              cacheReadPrice: 0.0003,
              cacheCreationPrice: 0.00375,
            },
            'gpt-4': { promptPrice: 0.03, completionPrice: 0.06 },
          },
        };
      });

      it('stays backward compatible for legacy 3-arg calls', () => {
        const cost = Shield360Helper.getChatModelCost('gpt-4', 100, 50);
        expect(parseFloat(cost)).toBeCloseTo(0.006, 8);
      });

      it('adds cache cost on top for the exclusive (Anthropic) convention', () => {
        const cost = Shield360Helper.getChatModelCost('claude-cache', 800, 500, 100, 100);
        const expected =
          (800 / 1000) * 0.003 +
          (500 / 1000) * 0.015 +
          (100 / 1000) * 0.0003 +
          (100 / 1000) * 0.00375;
        expect(parseFloat(cost)).toBeCloseTo(expected, 8);
      });

      it('does not bill cache tokens twice for the inclusive (OpenAI/LangChain) convention', () => {
        const inclusive = Shield360Helper.getChatModelCost('claude-cache', 1000, 500, 100, 100, true);
        const exclusive = Shield360Helper.getChatModelCost('claude-cache', 800, 500, 100, 100);
        expect(parseFloat(inclusive)).toBeCloseTo(parseFloat(exclusive), 8);
      });

      it('matches the legacy total when no cache price exists', () => {
        const cost = Shield360Helper.getChatModelCost('gpt-4', 1000, 500, 100, 100, true);
        expect(parseFloat(cost)).toBeCloseTo((1000 / 1000) * 0.03 + (500 / 1000) * 0.06, 8);
      });
    });
  });

  describe('getEmbedModelCost', () => {
    beforeEach(() => {
      Shield360Helper.pricingInfo = {
        embeddings: {
          'text-embedding-ada-002': 0.0001,
        },
      };
    });

    it('calculates embedding cost correctly', () => {
      // 500 tokens * 0.0001 / 1000 = 0.00005
      const cost = Shield360Helper.getEmbedModelCost('text-embedding-ada-002', 500);
      expect(cost).toBeCloseTo(0.00005, 7);
    });

    it('returns NaN for unknown model (undefined price, no exception thrown)', () => {
      const cost = Shield360Helper.getEmbedModelCost('unknown-embed-model', 100);
      expect(Number.isNaN(cost)).toBe(true);
    });

    it('returns 0 when pricingInfo is null', () => {
      Shield360Helper.pricingInfo = null;
      const cost = Shield360Helper.getEmbedModelCost('text-embedding-ada-002', 100);
      expect(cost).toBe(0);
    });
  });

  describe('getImageModelCost', () => {
    beforeEach(() => {
      Shield360Helper.pricingInfo = {
        images: {
          'dall-e-3': {
            hd: { '1024x1024': 0.08 },
            standard: { '1024x1024': 0.04 },
          },
        },
      };
    });

    it('returns the correct cost for a model/quality/size combination', () => {
      const cost = Shield360Helper.getImageModelCost('dall-e-3', '1024x1024', 'hd' as any);
      expect(cost).toBe(0.08);
    });

    it('returns 0 for unknown model', () => {
      const cost = Shield360Helper.getImageModelCost('unknown-model', '1024x1024', 'hd' as any);
      expect(cost).toBe(0);
    });
  });

  describe('getAudioModelCost', () => {
    beforeEach(() => {
      Shield360Helper.pricingInfo = {
        audio: {
          'tts-1': 0.015,
        },
      };
    });

    it('calculates audio cost by prompt length', () => {
      const prompt = 'Hello, world!'; // 13 chars
      const cost = Shield360Helper.getAudioModelCost('tts-1', prompt);
      // (13 / 1000) * 0.015 = 0.000195
      expect(cost).toBeCloseTo(0.000195, 6);
    });

    it('returns NaN for unknown model (undefined price, no exception thrown)', () => {
      const cost = Shield360Helper.getAudioModelCost('unknown-tts', 'hello');
      expect(Number.isNaN(cost)).toBe(true);
    });

    it('returns 0 and logs error when pricingInfo is null (covers catch block lines 72-74)', () => {
      Shield360Helper.pricingInfo = null;
      const cost = Shield360Helper.getAudioModelCost('tts-1', 'hello');
      expect(cost).toBe(0);
    });
  });

  describe('fetchPricingInfo', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('sets pricingInfo from a successful response', async () => {
      const mockData = { chat: { 'gpt-4': { promptPrice: 0.03, completionPrice: 0.06 } } };
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue(mockData),
      });
      await Shield360Helper.fetchPricingInfo();
      expect(Shield360Helper.pricingInfo).toEqual(mockData);
    });

    it('returns {} on non-ok HTTP response', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 404,
      });
      const result = await Shield360Helper.fetchPricingInfo();
      expect(result).toEqual({});
    });

    it('returns {} on network error', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('Network error'));
      const result = await Shield360Helper.fetchPricingInfo();
      expect(result).toEqual({});
    });
  });
});
