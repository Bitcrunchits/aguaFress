import { Module } from '@nestjs/common';
import { CommonModule } from '../common/common.module';
import { UploadModule } from '../common/upload/upload.module';
import { UsuarioClientModule } from '../common/usuario-client/usuario-client.module';
import { VENDEDOR_PROFILE_RESOLVER_PORT } from '../common/usuario-client/vendedor-profile-resolver.port';
import { TcpVendedorProfileResolverAdapter } from '../common/usuario-client/tcp-vendedor-profile-resolver.adapter';
import { CLIENTE_VENDEDOR_RESOLVER_PORT } from '../common/usuario-client/cliente-vendedor-resolver.port';
import { TcpClienteVendedorResolverAdapter } from '../common/usuario-client/tcp-cliente-vendedor-resolver.adapter';
import { ProductsModule } from '../products/products.module';
import { StockModule } from '../products/stock.module';
import { CategoriesModule } from '../categories/categories.module';
import { ProductsTcpController } from './products-tcp.controller';
import { CategoriesTcpController } from './categories-tcp.controller';
import { ProductsUploadTcpController } from './upload-tcp.controller';
import { StockTcpController } from './stock-tcp.controller';
import { TcpPayloadAdapter } from './tcp-payload-adapter.service';
import { VendedorTcpGuard } from './vendedor-tcp.guard';

@Module({
  imports: [CommonModule, UploadModule, UsuarioClientModule, ProductsModule, StockModule, CategoriesModule],
  controllers: [
    ProductsTcpController,
    StockTcpController,
    CategoriesTcpController,
    ProductsUploadTcpController,
  ],
  providers: [
    TcpPayloadAdapter,
    VendedorTcpGuard,
    { provide: VENDEDOR_PROFILE_RESOLVER_PORT, useClass: TcpVendedorProfileResolverAdapter },
    { provide: CLIENTE_VENDEDOR_RESOLVER_PORT, useClass: TcpClienteVendedorResolverAdapter },
  ],
})
export class TcpModule {}
