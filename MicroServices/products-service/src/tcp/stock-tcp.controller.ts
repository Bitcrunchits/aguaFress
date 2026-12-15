import { Controller, Inject, UseGuards } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { ProductStockService } from '../products/product-stock.service';
import { AdjustStockDto, AdjustStockV2Dto } from '../products/dto/adjust-stock.dto';
import {
  VENDEDOR_PROFILE_RESOLVER_PORT,
  type VendedorProfileResolverPort,
} from '../common/usuario-client/vendedor-profile-resolver.port';
import { TcpPayloadAdapter } from './tcp-payload-adapter.service';
import { VendedorTcpGuard } from './vendedor-tcp.guard';
import type { TcpPayload } from './tcp-payload';

/**
 * Internal stock endpoints (TCP only).
 *
 * Kept separate from ProductsTcpController (SRP): inventory adjustment is
 * consumed by the order-confirmation flow, not by the product catalog UI.
 */
@Controller()
export class StockTcpController {
  constructor(
    private readonly productStockService: ProductStockService,
    private readonly payloadAdapter: TcpPayloadAdapter,
    @Inject(VENDEDOR_PROFILE_RESOLVER_PORT)
    private readonly vendedorResolver: VendedorProfileResolverPort,
  ) {}

  // products.adjust_stock — internal (TCP), auth: VENDEDOR
  // Atomic batch decrement; purchase flows consume it server-side.
  @MessagePattern('products.adjust_stock')
  @UseGuards(VendedorTcpGuard)
  async adjustStock(@Payload() payload: TcpPayload) {
    const dto = await this.payloadAdapter.body(payload, AdjustStockDto);
    const authUserId = this.payloadAdapter.userId(payload);
    const vendedorId = await this.vendedorResolver.resolveActiveVendedorIdByAuthUserId(authUserId);
    return this.productStockService.adjustStock(vendedorId, dto);
  }

  @MessagePattern('products.adjust_stock_v2')
  @UseGuards(VendedorTcpGuard)
  async adjustStockV2(@Payload() payload: TcpPayload) {
    const dto = await this.payloadAdapter.body(payload, AdjustStockV2Dto);
    const authUserId = this.payloadAdapter.userId(payload);
    const vendedorId = await this.vendedorResolver.resolveActiveVendedorIdByAuthUserId(authUserId);
    return this.productStockService.adjustStockV2(vendedorId, dto);
  }
}
