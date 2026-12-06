import { authorizationTypes, findDefaultAsset } from "@x402/evm"
import type { PaymentRequirements } from "@x402/core/types"
import { getAddress, type PrivateKeyAccount } from "viem"
import { celo } from "viem/chains"
import { campaignPurchaseNonce } from "./service.js"

export function campaignPaymentScheme(account: PrivateKeyAccount, resourcePath: string, requestId: string) {
  return {
    scheme: "exact",
    findDefaultAsset,
    async createPaymentPayload(x402Version: number, requirements: PaymentRequirements) {
      const message = {
        from: account.address,
        to: getAddress(requirements.payTo),
        value: BigInt(requirements.amount),
        validAfter: 0n,
        validBefore: BigInt(Math.floor(Date.now() / 1000) + requirements.maxTimeoutSeconds),
        nonce: campaignPurchaseNonce(resourcePath, requestId, account.address, requirements.payTo),
      }
      const signature = await account.signTypedData({
        domain: { name: "USDC", version: "2", chainId: celo.id, verifyingContract: getAddress(requirements.asset) },
        types: authorizationTypes,
        primaryType: "TransferWithAuthorization",
        message,
      })
      return {
        x402Version,
        payload: {
          signature,
          authorization: {
            ...message, value: message.value.toString(), validAfter: message.validAfter.toString(),
            validBefore: message.validBefore.toString(),
          },
        },
      }
    },
  }
}
