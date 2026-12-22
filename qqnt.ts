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

const CONFIG_API =
  'https://qq-web.cdn-go.cn/im.qq.com_new/latest/rainbow/pcConfig.json'
const SIGN_API =
  'https://im.qq.com/http2rpc/gotrpc/noauth/trpc.qqntv2.urlsign.UrlSign/GetSign'

export default async function handleRequest(
  request: Request,
): Promise<Response> {
  const sp = new URLSearchParams(new URL(request.url).search)

  let arch = sp.get('arch')?.toLowerCase() ?? 'x64'
  if (arch === '86') arch = 'x86'
  if (arch === '64') arch = 'x64'
  if (arch === 'arm') arch = 'arm64'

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
    configResponse = await doradoFetch(CONFIG_API, { method: 'GET' })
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

  const versionParam = sp.get('version')
  if (versionParam && versionParam !== version) {
    return jsonResponse(
      {
        message:
          `requested version ${versionParam}, current available version is ${version}`,
      },
      400,
    )
  }

  // Version check requests stop here, skip the sign round-trip
  if (!sp.has('dl')) {
    return jsonResponse({ version })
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
