"""Serialise external ComfyUI submissions with the Studio's single-card teLa worker."""
import asyncio, os, secrets
from aiohttp import web
from server import PromptServer

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}
secret = os.environ.pop('H3_GPU_GATE','')
if secret:
    instance = PromptServer.instance
    guard = asyncio.Lock()
    reserved = False

    @web.middleware
    async def dispatch(request,handler):
        if request.method == 'POST' and request.path.rstrip('/') in ('/prompt','/api/prompt'):
            async with guard:
                if reserved:
                    return web.json_response({'error':{'type':'gpu_busy','message':'teLa 正在使用显卡，请稍后再提交。'},'node_errors':{}},status=409)
                return await handler(request)
        return await handler(request)
    instance.app.middlewares.append(dispatch)

    @instance.routes.post('/h3-gate')
    async def reserve(request):
        global reserved
        if not secrets.compare_digest(request.headers.get('X-H3-Gate',''),secret): raise web.HTTPForbidden()
        want = (await request.json()).get('reserved')
        if type(want) is not bool: raise web.HTTPBadRequest()
        async with guard:
            if want and instance.prompt_queue.get_tasks_remaining(): return web.json_response({'busy':True})
            reserved = want
            return web.json_response({'reserved':reserved})
