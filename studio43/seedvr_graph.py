"""Native 3B SeedVR2 with overlap and remux of the original audio in assets."""
import relay_graph

MODEL = 'seedvr2_3b_int8_convrot.safetensors'
VAE = 'seedvr2_ema_vae_fp16.safetensors'
OUTPUT_NODE = relay_graph.OUTPUT_NODE

def build(name, prefix):
    g = relay_graph.build(name, prefix)
    def node(key, kind, **inputs):
        g[key] = dict(class_type=kind, inputs=inputs)
        return [key,0]
    model = node('4','UNETLoader',unet_name=MODEL,weight_dtype='default')
    vae = node('7','VAELoader',vae_name=VAE)
    resized = node('8','ImageScaleBy',image=['2',0],upscale_method='lanczos',scale_by=2.0)
    padded = node('9','SeedVR2Preprocess',resized_images=resized)
    encoded = node('10','VAEEncode',pixels=padded,vae=vae)
    latent = node('11','SeedVR2TemporalChunk',latent=encoded,temporal_overlap=1,chunking_mode='manual',
                  **{'chunking_mode.frames_per_chunk':21})
    cond = node('5','SeedVR2Conditioning',model=model,vae_conditioning=latent)
    g['6']['inputs'].update(positive=cond,negative=['5',1],latent_image=latent)
    merged = node('12','SeedVR2TemporalMerge',latents=['6',0],temporal_overlap=['11',1])
    decoded = node('13','VAEDecode',samples=merged,vae=vae)
    node('104','SeedVR2PostProcessing',images=decoded,original_resized_images=resized,color_correction_method='lab')
    return g
