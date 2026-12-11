/** 接口出错:message 来自后端(上传相关接口是英文,其他接口可能是中文);网络不通 status = 0 */
export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}
