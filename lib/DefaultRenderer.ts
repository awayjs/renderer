import { IAssetClass } from '@awayjs/core';
import { BitmapImage2D, IContextGL } from '@awayjs/stage';
import { INode, PickGroup } from '@awayjs/view';
import { RenderGroup, RenderPool } from './RenderGroup';
import { DepthRenderer } from './DepthRenderer';
import { DistanceRenderer } from './DistanceRenderer';
import { RendererBase } from './RendererBase';
import { _IRender_MaterialClass } from './base/_IRender_MaterialClass';
import { CacheRenderer } from './CacheRenderer';

/**
 * The DefaultRenderer class provides the default rendering method. It renders the scene graph objects using the
 * materials assigned to them.
 *
 * @class away.render.DefaultRenderer
 */
export class DefaultRenderer extends RendererBase {
	public static assetType: string = '[renderer DefaultRenderer]';

	private _requireDepthRender: boolean;

	private _distanceRenderer: DistanceRenderer;
	private _depthRenderer: DepthRenderer;

	public _depthRender: BitmapImage2D;

	public get antiAlias(): number {
		return this.stage.antiAlias;
	}

	public set antiAlias(value: number) {
		this.stage.antiAlias = value;
	}

	/**
	 *
	 */
	public get depthPrepass(): boolean {
		return this._depthPrepass;
	}

	public set depthPrepass(value: boolean) {
		this._depthPrepass = value;
	}

	/**
	 * Creates a new DefaultRenderer object.
	 */
	constructor() {
		super();

		this._traverserGroup = RenderGroup.getInstance(CacheRenderer);
		this._maskGroup = RenderGroup.getInstance(DefaultRenderer);
	}

	public init(node: INode, pool: RenderPool): void {
		super.init(node, pool);

		this._depthRenderer = RenderGroup
			.getInstance(DepthRenderer)
			.getRenderer(this.view, node);

		this._distanceRenderer = RenderGroup
			.getInstance(DistanceRenderer)
			.getRenderer(this.view, node);
	}

	/**
	 *
	 */
	public enterNode(node: INode): boolean {
		const enter: boolean = super.enterNode(node);

		if (enter && node.boundsVisible)
			this.applyEntity(node.getBoundsPrimitive(PickGroup.getPool(this.view)));

		return enter;
	}

	public render(
		enableDepthAndStencil: boolean = true,
		surfaceSelector: number = 0,
		mipmapSelector: number = 0,
		maskConfig: number = 0): void {

		if (!this.stage.recoverFromDisposal()) {//if context has Disposed by the OS,don't render at this frame
			return;
		}

		// Resolve deferred mask recaches before traversing, so a descendant
		// cache can recache even when a parent cache would skip its subtree.
		// This lives on the root DefaultRenderer so a RendererBase-only
		// change (filter/mask order) cannot drop the flush.
		if (!this.parent)
			CacheRenderer.flushMaskRecache();

		if (this._requireDepthRender)
			this._renderSceneDepthToTexture();

		if (this._depthPrepass)
			this._renderDepthPrepass();

		//this._view.target = null;
		super.render(enableDepthAndStencil, surfaceSelector, mipmapSelector, maskConfig);

		if (!maskConfig)
			this.view.present();
	}

	public onClear(): void {
		super.onClear();

		if (this._pRttBufferManager) {
			this._pRttBufferManager.dispose();
			this._pRttBufferManager = null;
		}

		this._depthRenderer.onClear();
		this._distanceRenderer.onClear();
		this._depthRenderer = null;
		this._distanceRenderer = null;

		this._depthRender = null;
	}

	/**
	 *
	 */
	private _renderDepthPrepass(): void {
		this._depthRenderer.disableColor = true;

		this._depthRenderer.view.projection = this.view.projection;
		this._depthRenderer.view.target = null;
		this._depthRenderer.render();

		this._depthRenderer.disableColor = false;
	}

	/**
	 *
	 */
	private _renderSceneDepthToTexture(): void {
		if (this._depthTextureDirty || !this._depthRender)
			this.initDepthTexture(<IContextGL> this.stage.context);

		this._depthRenderer.render();
	}

	/**
	 *
	 */
	private initDepthTexture(context: IContextGL): void {
		this._depthTextureDirty = false;

		if (this._depthRender)
			this._depthRender.dispose();

		this._depthRender = new BitmapImage2D(
			this._pRttBufferManager.textureWidth,
			this._pRttBufferManager.textureHeight);

		this._depthRenderer.view.target = this._depthRender;
		this._depthRenderer.view.projection = this.view.projection;
	}

	public static registerMaterial(renderMaterialClass: _IRender_MaterialClass, materialClass: IAssetClass): void {
		RenderGroup.getInstance(DefaultRenderer).registerMaterial(renderMaterialClass, materialClass);
	}
}