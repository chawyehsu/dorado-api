import { doradoFetch, jsonResponse } from './utils.ts'

interface PcConfig {
  Windows?: WindowsConfig
}

interface WindowsConfig {
  version?: string
  ntDownloadUrl?: string
  ntDownloadX64Url?: string
  ntDownloadARMUrl?: string
}

interface SignResponse {
  retcode?: number
  msg?: string
  data?: {
    url?: string
  }
}

// Fetch the config through the im.qq.com proxy with a cache-buster: the
// cdn-go.cn CDN is known to serve stale configs on some networks and caches
// for ~11 minutes, the buster makes every call fetch the latest from the origin
const CONFIG_API =
  'https://im.qq.com/proxy/domain/cdn-go.cn/qq-web/im.qq.com_new/latest/rainbow/pcConfig.json'
const SIGN_API =
  'https://im.qq.com/http2rpc/gotrpc/noauth/trpc.qqntv2.urlsign.UrlSign/GetSign'

export default async function handleRequest(
  request: Request,
): Promise<Response> {
  const sp = new URLSearchParams(new URL(request.url).search)

  const arch = sp.get('arch')?.toLowerCase() ?? 'x64'
  const configKey = ({
    'x86': 'ntDownloadUrl',
    'x64': 'ntDownloadX64Url',
    'arm64': 'ntDownloadARMUrl',
  } as Record<string, keyof WindowsConfig>)[arch]

  if (!configKey) {
    return jsonResponse(
      { message: 'arch parameter is invalid, supported: x86, x64, arm64' },
      400,
    )
  }

  let configResponse: Response
  try {
    configResponse = await doradoFetch(`${CONFIG_API}?t=${Date.now()}`, {
      method: 'GET',
    })
  } catch (error) {
    return jsonResponse(
      {
        message: error instanceof Error
          ? error.message
          : 'Upstream fetch failed, please try again later.',
      },
      502,
    )
  }

  if (!configResponse.ok) {
    return jsonResponse({ message: "couldn't process your request" }, 500)
  }

  const config: PcConfig = await configResponse.json()
  const downloadUrl = config.Windows?.[configKey]
  const version = config.Windows?.version

  if (!downloadUrl || !version) {
    return jsonResponse({ message: "couldn't find download url" }, 500)
  }

  // The upstream may re-release the same version with a different build number
  // (QQ_9.9.38_261216_x64_01.exe → build 261216), so carry it in the version
  // (e.g. 9.9.38.261216) to tell them apart
  const build = downloadUrl.match(/QQ_[\d.]+_(\d+)_/)?.[1]
  if (!build) {
    return jsonResponse({ message: "couldn't find build number" }, 500)
  }
  const fullVersion = `${version}.${build}`

  const versionParam = sp.get('version')
  if (versionParam && versionParam !== fullVersion) {
    return jsonResponse(
      {
        message:
          `requested version ${versionParam}, current available version is ${fullVersion}`,
      },
      400,
    )
  }

  // Version check requests stop here, skip the sign round-trip
  if (!sp.has('dl')) {
    return jsonResponse({ version: fullVersion })
  }

  // Unsigned download urls are rejected by qqdl.gtimg.cn (403), exchange the
  // url for a signed one first. The signed url expires in ~10 minutes.
  let signResponse: Response
  try {
    signResponse = await doradoFetch(SIGN_API, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-oidb': '{"uint32_command":"0x9b8e","uint32_service_type":1}',
        // tgw_l7_route from https://im.qq.com/index/ is a tencent gateway
        // load-balancer routing cookie, not an auth token: the sign api does not
        // validate it, so no refresh is needed when it goes stale
        cookie: 'tgw_l7_route=c36a0484633053f6d7029354b1cf471e',
        referer: 'https://im.qq.com/index/',
      },
      body: JSON.stringify({ url: downloadUrl }),
    })
  } catch (error) {
    return jsonResponse(
      {
        message: error instanceof Error
          ? error.message
          : 'Upstream fetch failed, please try again later.',
      },
      502,
    )
  }

  const data: SignResponse = await signResponse.json()
  if (data.retcode !== 0 || !data.data?.url) {
    return jsonResponse(
      { message: data.msg ?? "couldn't process your request" },
      502,
    )
  }

  return Response.redirect(data.data.url, 302)
}
