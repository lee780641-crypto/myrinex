"""Native ComfyUI RelayVSR X2. Source is always a verified, locked local video."""
from graph import _relative
MODEL='relayvsr_x2_lightx2v_int8_convrot.safetensors'
VAE='relayvsr_flash_vae_x2_fp32.safetensors'
OUTPUT_NODE='106'
def build(name,prefix):
    return {
        '1':{'class_type':'LoadVideo','inputs':{'file':_relative(name)}},
        '2':{'class_type':'GetVideoComponents','inputs':{'video':['1',0]}},
        '4':{'class_type':'UNETLoader','inputs':{'unet_name':MODEL,'weight_dtype':'default'}},
        '5':{'class_type':'RelayVSRConditioning','inputs':{'model':['4',0],'images':['2',0]}},
        '6':{'class_type':'KSampler','inputs':{'model':['4',0],'seed':42,'steps':1,'cfg':1.0,'sampler_name':'euler','scheduler':'simple','positive':['5',0],'negative':['5',0],'latent_image':['5',1],'denoise':1.0}},
        '7':{'class_type':'VAELoader','inputs':{'vae_name':VAE}},
        '104':{'class_type':'VSRDecode','inputs':{'samples':['6',0],'vae':['7',0],'images':['2',0],'detail':1.0}},
        '105':{'class_type':'CreateVideo','inputs':{'images':['104',0],'fps':['2',2],'bit_depth':8,'color_space':'sRGB'}},
        OUTPUT_NODE:{'class_type':'SaveVideo','inputs':{'video':['105',0],'filename_prefix':_relative(prefix),'format':'mp4','format.codec':'h264','format.codec.encoding':'re-encode','format.codec.encoding.crf':15.0}}
    }
