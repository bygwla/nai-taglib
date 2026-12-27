// 测试 NAI API 连通性：只跑 1 张小图，验证 token 和模型名
const TOKEN = process.env.NAI_TOKEN;
const MODEL = process.env.NAI_MODEL || 'nai-diffusion-4-5-full';

const prompt = 'masterpiece, best quality, 1girl, solo, white hair, blue eyes, simple background';
const negative = 'lowres, bad anatomy, bad hands, worst quality';

const body = {
  input: prompt,
  model: MODEL,
  action: 'generate',
  parameters: {
    width: 512,
    height: 768,
    scale: 5,
    sampler: 'k_euler_ancestral',
    steps: 28,
    n_samples: 1,
    ucPreset: 0,
    qualityToggle: true,
    sm: false,
    sm_dyn: false,
    dynamic_thresholding: false,
    controlnet_strength: 1,
    legacy: false,
    add_original_image: false,
    cfg_rescale: 0,
    noise_schedule: 'karras',
    legacy_v3_extend: false,
    negative_prompt: negative,
    v4_prompt: { caption: { base_caption: prompt, char_captions: [] }, use_coords: false, use_order: true },
    v4_negative_prompt: { caption: { base_caption: negative, char_captions: [] } },
  },
};

const t0 = Date.now();
const res = await fetch('https://api.novelai.net/ai/generate-image', {
  method: 'POST',
  headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
console.log('HTTP', res.status, res.headers.get('content-type'), `${Date.now() - t0}ms`);
const buf = Buffer.from(await res.arrayBuffer());
console.log('返回字节', buf.length);
if (!res.ok) {
  console.log(buf.toString('utf8').slice(0, 500));
  process.exit(1);
}
console.log('前几个字节:', buf.subarray(0, 4).toString('hex'), '(504b0304=zip, 89504e47=png)');
