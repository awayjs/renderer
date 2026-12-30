import {
	Matrix3D,
	Plane3D,
	Vector3D,
	AbstractionBase,
	IAsset,
	Box,
	Rectangle,
	IAbstraction,
	IAbstractionPool,
} from '@awayjs/core';

import {
	BitmapImage2D,
	ContextGLBlendFactor,
	ContextGLCompareMode,
	ContextGLStencilAction,
	ContextGLTriangleFace,
	IContextGL,
	Stage,
	StageEvent,
	ContextGLClearMask,
	RTTBufferManager,
	Image2D,
	ImageSampler,
	BlendMode,
	isNativeBlend,
	Settings as StageSettings
} from '@awayjs/stage';

import {
	View,
	ViewEvent,
	IPartitionTraverser,
	IEntityTraverser,
	INode,
	ContainerNode,
	BoundsPicker,
	PickGroup,
	PickEntity,
} from '@awayjs/view';

import { _Render_MaterialBase } from './base/_Render_MaterialBase';
import { _Render_RenderableBase } from './base/_Render_RenderableBase';
import { RenderEntity } from './base/RenderEntity';
import { IMapper } from './base/IMapper';
import { RenderGroup, RenderPool } from './RenderGroup';

import { IRenderEntitySorter } from './sort/IRenderEntitySorter';
import { RenderableMergeSort } from './sort/RenderableMergeSort';
import { _Render_Renderer, CacheRenderer } from './CacheRenderer';
import { _Render_ElementsBase } from './base/_Render_ElementsBase';
import { Style } from './base/Style';
import { StyleEvent } from './events/StyleEvent';
import { IRenderable } from './base/IRenderable';
import { AbstractionSet } from '@awayjs/core/dist/lib/base/AbstractionSet';

/**
 * RendererBase forms an abstract base class for classes that are used in the rendering pipeline to render the
 * contents of a partition
 *
 * @class away.render.RendererBase
 */
export class RendererBase extends AbstractionBase implements IPartitionTraverser, IEntityTraverser, IAbstractionPool {
	private static _store: RenderEntity[] = [];
	private static _tmpMatrix3D: Matrix3D = new Matrix3D();
	private static _tmpBox: Box = new Box();
	public static _collectionMark = 0;

	public readonly abstractions: AbstractionSet;

	public _renderObjects: Record<number, _Render_Renderer> = {};

	protected _renderMatrix: Matrix3D = new Matrix3D();
	private _boundsPicker: BoundsPicker;
	private _boundsScale: number = 1;
	protected _filterScale: number = 1;
	private _drawScale: number = 1;
	private _globalPlanes: Plane3D[];
	private _maskConfig: number;
	private _maskId: number;
	private _activeMasksDirty: boolean;
	private _activeMaskOwners: ContainerNode[];
	protected _paddedBounds: Rectangle = new Rectangle();
	protected _contentBounds: Rectangle = new Rectangle();
	private _bounds: Box = new Box();
	protected _style: Style;
	protected _boundsDirty: boolean = true;
	private _mappers: Array<IMapper> = new Array<IMapper>();
	private _elementsPools: Record<string, _Render_ElementsBase> = {};

	protected _context: IContextGL;

	public _cameraTransform: Matrix3D;
	private _cameraForward: Vector3D = new Vector3D();

	public _pRttBufferManager: RTTBufferManager;

	protected _depthTextureDirty: boolean = true;
	protected _depthPrepass: boolean = false;

	private _snapshotBitmapImage2D: BitmapImage2D;
	private _snapshotRequired: boolean;

	private _onInvalidateProperties: (event: StyleEvent) => void;
	private _onContextUpdateDelegate: (event: StageEvent) => void;
	protected _onSizeInvalidateDelegate: (event: ViewEvent | StageEvent) => void;

	public _pNumElements: number = 0;

	protected _opaqueRenderables: _Render_RenderableBase[] = [];
	protected _blendedRenderables: _Render_RenderableBase[] = [];
	public _disableColor: boolean = false;
	public _disableClear: boolean = false;
	public _renderBlended: boolean = true;
	private _cullPlanes: Array<Plane3D>;
	private _customCullPlanes: Array<Plane3D>;
	private _numCullPlanes: number = 0;
	protected _traverserGroup: RenderGroup;
	protected _maskGroup: RenderGroup;
	private _pickEntity: PickEntity;
	private _renderEntity: RenderEntity;
	private _parent: RendererBase | undefined;
	private _children: RendererBase[] = [];
	private _numChildren: number = 0;

	/**
	 *
	 */
	public get cullPlanes(): Array<Plane3D> {
		return this._customCullPlanes;
	}

	public set cullPlanes(value: Array<Plane3D>) {
		this._customCullPlanes = value;
	}

	public get renderBlended(): boolean {
		return this._renderBlended;
	}

	public set renderBlended(value: boolean) {
		this._renderBlended = value;
	}

	public get disableColor(): boolean {
		return this._disableColor;
	}

	public set disableColor(value: boolean) {
		if (this._disableColor == value)
			return;

		this._disableColor = value;

		this._invalid = true;
	}

	public get disableClear(): boolean {
		return this._disableClear;
	}

	public set disableClear(value: boolean) {
		if (this._disableClear == value)
			return;

		this._disableClear = value;

		this._invalid = true;
	}

	/**
	 *
	 */
	public get numElements(): number {
		return this._pNumElements;
	}

	public get context(): IContextGL {
		return this._context;
	}

	public getPaddedBounds(): Rectangle {
		if (this._boundsDirty)
			this._updateBounds();

		return this._paddedBounds;
	}

	public getBounds(): Box {
		if (this._boundsDirty)
			this._updateBounds();

		return this._bounds;
	}

	public getBoundsScale(): number {
		if (this._boundsDirty)
			this._updateBounds();

		return this._boundsScale;
	}

	/**
	 *
	 */
	public get style(): Style {
		if (this._boundsDirty)
			this._updateBounds();

		return this._style;
	}

	public set style(value: Style) {
		if (this._style == value)
			return;

		if (this._style)
			this._style.removeEventListener(StyleEvent.INVALIDATE_PROPERTIES, this._onInvalidateProperties);

		this._style = value;

		if (this._style)
			this._style.addEventListener(StyleEvent.INVALIDATE_PROPERTIES, this._onInvalidateProperties);

		this._onInvalidateStyle();
	}

	public get parent(): RendererBase | undefined {
		return this._parent;
	}

	public setParent(parent: RendererBase | undefined) {
		if (this._parent === parent)
			return;

		if (this._parent) {
			this._parent.removeChild(this);
			this._parent._boundsDirty = true;
		}

		this._parent = parent;

		if (this._parent) {
			this._parent.addChild(this);
			this._parent._boundsDirty = true;
			// Pad size can stay the same when a descendant cache is first
			// attached (the union was already as large as the child's pad).
			// Recache so the parent image includes the child, not just
			// refresh bounds.
			this._parent.onInvalidate();
		} else {
			this.isBitmapMask = false;
		}
	}

	/**
	 * True when this renderer draws the bitmap mask of its parent renderer's node.
	 * Set by the parent renderer when it hands out this renderer as a traverser.
	 */
	public isBitmapMask: boolean = false;

	/**
	 * True when a child renderer is the bitmap mask this cache blends in.
	 * Set in addChild, cleared in removeChild.
	 */
	public isBitmapParent: boolean = false;

	/**
	 * Set by ContainerNode while it visits its bitmap mask node after its other content.
	 */
	public isBitmapMaskVisit: boolean = false;

	public rootView: View;

	/**
	 *
	 */
	public renderableSorter: IRenderEntitySorter = new RenderableMergeSort();

	public get node(): ContainerNode {
		return <ContainerNode> this._asset;
	}

	public get pool(): RenderPool {
		return <RenderPool> this._pool;
	}

	public view: View;

	public stage: Stage;

	public get blendMode(): string {
		const containerBlend = <string> this.node.container.blendMode;

		// a bitmap mask is drawn last into its owner's cached image,
		// multiplying the owner's pixels by the mask's alpha
		if (this.isBitmapMask)
			return BlendMode.ALPHA;

		// native blends
		if (isNativeBlend(containerBlend))
			return containerBlend;

		return BlendMode.LAYER;
	}

	public get useNonNativeBlend(): boolean {
		return StageSettings.USE_NON_NATIVE_BLEND
				&& (<ContainerNode> this._asset).container.blendMode
				&& (<ContainerNode> this._asset).container.blendMode !== BlendMode.NORMAL
				&& this.blendMode == BlendMode.LAYER;
	}

	constructor() {
		super();

		this.abstractions = new AbstractionSet(this);
		this._onInvalidateProperties = (_event: StyleEvent) => this._onInvalidateStyle();
		this._onSizeInvalidateDelegate = (event: ViewEvent | StageEvent) => this.onSizeInvalidate(event);
		this._onContextUpdateDelegate = (event: StageEvent) => this.onContextUpdate(event);
	}

	/**
	 * Creates a new RendererBase object.
	 */
	public init(node: INode, pool: RenderPool): void {
		super.init(node, pool);

		this.style = new Style();
		this.view = pool.view;
		this.stage = this.view.stage;
		this.rootView = this.view;

		this.stage.addEventListener(StageEvent.CONTEXT_CREATED, this._onContextUpdateDelegate);
		this.stage.addEventListener(StageEvent.CONTEXT_RECREATED, this._onContextUpdateDelegate);
		this.view.addEventListener(ViewEvent.INVALIDATE_SIZE, this._onSizeInvalidateDelegate);

		this._boundsPicker = PickGroup.getPool(this.rootView).getBoundsPicker(node);

		if (this.stage.context)
			this._context = <IContextGL> this.stage.context;
	}

	public onClear(): void {
		// isBitmapMask is still set, so removeChild can see it.
		this.setParent(undefined);
		this.clear();

		super.onClear();

		this.stage.removeEventListener(StageEvent.CONTEXT_CREATED, this._onContextUpdateDelegate);
		this.stage.removeEventListener(StageEvent.CONTEXT_RECREATED, this._onContextUpdateDelegate);
		this.view.removeEventListener(ViewEvent.INVALIDATE_SIZE, this._onSizeInvalidateDelegate);

		this.isBitmapParent = false;

		this.view = null;
		this.stage = null;
		this.style = null;
		this.rootView = null;

		this._boundsPicker = null;
		this._activeMasksDirty = false;
		this._activeMaskOwners = null;
		this._renderEntity = null;

		this.abstractions.forEach((entity: RenderEntity) => entity.onClear());

		this.resetHead();

		for (const key in  this._elementsPools) {
			this._elementsPools[key].clear();
			delete this._elementsPools[key];
		}

		this._boundsDirty = true;

		this._disableColor = false;
		this._disableClear = false;
		this._renderBlended = true;
	}

	public onInvalidate(): void {
		super.onInvalidate();

		this._boundsDirty = true;
	}

	public addChild(child: RendererBase): void {
		this._children.push(child);

		this._numChildren++;

		if (child.isBitmapMask)
			this.isBitmapParent = true;
	}

	public removeChild(child: RendererBase): void {
		if (child.isBitmapMask)
			this.isBitmapParent = false;

		this._numChildren--;

		const index = this._children.indexOf(child);

		if (index === this._numChildren) {
			this._children.pop();
		} else {
			this._children.splice(index, 1)[0];
		}
	}

	public update(node: INode): void {
		//update mappers
		const len: number = this._mappers.length;
		for (let i: number = 0; i < len; i++)
			this._mappers[i].update(this.view, node);
	}

	public _addMapper(mapper: IMapper) {
		if (this._mappers.indexOf(mapper) != -1)
			return;

		this._mappers.push(mapper);
	}

	public _removeMapper(mapper: IMapper) {
		const index: number = this._mappers.indexOf(mapper);

		if (index != -1)
			this._mappers.splice(index, 1);
	}

	public getRenderElements(elements: IAsset): _Render_ElementsBase {

		return this._elementsPools[elements.assetType]
			|| (this._elementsPools[elements.assetType] = new (RenderGroup.getRenderElementsClass(elements))(this));
	}

	public requestAbstraction(asset: IAsset): RenderEntity {
		return RendererBase._store.length ? <RenderEntity> RendererBase._store.pop() : new RenderEntity();
	}

	public storeAbstraction(abstraction: RenderEntity): void {
		RendererBase._store.push(abstraction);
	}

	/**
	 * Renders the potentially visible geometry to the back buffer or texture.
	 * @param target An option target texture to render to.
	 * @param surfaceSelector The index of a CubeTexture's face to render to.
	 * @param additionalClearMask Additional clear mask information, in case extra clear channels are to be omitted.
	 */
	public render(
		enableDepthAndStencil: boolean = true, surfaceSelector: number = 0,
		mipmapSelector: number = 0, maskConfig: number = 0): void {

		//TODO refactor setTarget so that rendertextures are created before this check
		// if (!this._stage || !this._context)
		// 	return;
		this._maskConfig = maskConfig;

		//check for mask rendering
		if (this._maskConfig) {
			this._disableClear = true;
			this._disableColor = true;
		}

		this.update(<ContainerNode> this._asset);

		// invalidate mipmaps (if target exists) to regenerate if required
		if (this.view.target)
			this.view.target.invalidateMipmaps();

		// this._pRttViewProjectionMatrix.copyFrom(projection.viewMatrix3D);
		// this._pRttViewProjectionMatrix.appendScale(this.textureRatioX, this.textureRatioY, 1);

		/*
		 if (_backgroundImageRenderer)
		 _backgroundImageRenderer.render();
		 */

		if (!StageSettings.USE_NON_NATIVE_BLEND || this._invalid)
			this.traverse();

		this.executeRender(enableDepthAndStencil, surfaceSelector, mipmapSelector);

		//line required for correct rendering when using away3d with starling.
		//DO NOT REMOVE UNLESS STARLING INTEGRATION IS RETESTED!
		//this._context.setDepthTest(false, ContextGLCompareMode.LESS_EQUAL); //oopsie

		if (!this.view.shareContext || this.view.target) {
			if (this._snapshotRequired && this._snapshotBitmapImage2D) {
				this._context.drawToBitmapImage2D(this._snapshotBitmapImage2D);
				this._snapshotRequired = false;
			}
		}
	}

	public resetHead(): void {
		//reset head values
		this._blendedRenderables = [];
		this._opaqueRenderables = [];

	}

	public traverse(): void {
		this.resetHead();

		this._invalid = false;
		this._pNumElements = 0;
		this._activeMaskOwners = null;

		this._cameraTransform = this.view.projection.transform.matrix3D;
		this._cameraForward = this.view.projection.transform.forwardVector;
		this._cullPlanes = this._customCullPlanes ? this._customCullPlanes : this.view.projection.viewFrustumPlanes;
		this._numCullPlanes = this._cullPlanes ? this._cullPlanes.length : 0;
		// bounds are relative to the global node, so express planes in that space
		this._cullPlanes = this._planesInGlobalSpace((<ContainerNode> this._asset).partitionNode.globalNode);
		this._maskId = (<ContainerNode> this._asset).getMaskId();

		RendererBase._collectionMark++;

		(<ContainerNode> this._asset).acceptTraverser(this);

		//sort the resulting renderables
		if (this.renderableSorter) {
			// this._pOpaqueRenderableHead = this.renderableSorter.sortOpaqueRenderables(this._pOpaqueRenderableHead);
			// this._pBlendedRenderableHead = this.renderableSorter.sortBlendedRenderables(this._pBlendedRenderableHead);
		}
	}

	public _iRenderCascades(
		enableDepthAndStencil: boolean = true, surfaceSelector: number = 0): void {
		// this._stage.setRenderTarget(target, true, 0);
		// this._context.clear(1, 1, 1, 1, 1, 0);

		// this._context.setBlendFactors(ContextGLBlendFactor.ONE, ContextGLBlendFactor.ZERO);
		// this._context.setDepthTest(true, ContextGLCompareMode.LESS);

		// var head:_Render_RenderableBase = this._pOpaqueRenderableHead;

		// var first:boolean = true;

		// //TODO cascades must have separate collectors, rather than separate draw commands
		// for (var i:number = numCascades - 1; i >= 0; --i) {
		// 	//this._stage.scissorRect = scissorRects[i];
		// 	//this.drawCascadeRenderables(head, cameras[i], first? null : cameras[i].frustumPlanes);
		// 	first = false;
		// }

		// line required for correct rendering when using away3d with starling.
		// DO NOT REMOVE UNLESS STARLING INTEGRATION IS RETESTED!
		// this._context.setDepthTest(false, ContextGLCompareMode.LESS_EQUAL);
	}

	/**
	 * Renders the potentially visible geometry to the back buffer or texture. Only executed if everything is set up.
	 *
	 * @param target An option target texture to render to.
	 * @param surfaceSelector The index of a CubeTexture's face to render to.
	 * @param additionalClearMask Additional clear mask information, in case extra clear channels are to be omitted.
	 */
	public executeRender(
		enableDepthAndStencil: boolean = true, surfaceSelector: number = 0, mipmapSelector: number = 0): void {

		//initialise blend mode
		this._context.setBlendFactors(ContextGLBlendFactor.ONE, ContextGLBlendFactor.ZERO);

		//initialise depth test
		this._context.setDepthTest(true, ContextGLCompareMode.LESS_EQUAL);

		//initialise color mask
		if (this._disableColor)
			this._context.setColorMask(false, false, false, false);
		else
			this._context.setColorMask(true, true, true, true);

		//TODO: allow sharedContexts for image targets
		this.view.clear(
			!this._depthPrepass && !this._disableClear,
			enableDepthAndStencil,
			surfaceSelector,
			mipmapSelector,
			(!this.view.shareContext || this.view.target)
				? ContextGLClearMask.ALL
				: ContextGLClearMask.DEPTH);

		//initialise stencil
		if (this._maskConfig)
			this._context.enableStencil();
		else
			this._context.disableStencil();

		this.drawRenderables(this._opaqueRenderables);

		if (this._renderBlended)
			this.drawRenderables(this._blendedRenderables);
	}

	/*
	 * Will draw the renderer's output on next render to the provided bitmap data.
	 * */
	public queueSnapshot(bmd: BitmapImage2D): void {
		this._snapshotRequired = true;
		this._snapshotBitmapImage2D = bmd;
	}

	//private drawCascadeRenderables(renderRenderable:_Render_RenderableBase, camera:Camera, cullPlanes:Array<Plane3D>)
	//{
	//	var renderRenderable2:_Render_RenderableBase;
	//	var render:_Render_MaterialBase;
	//	var pass:IPass;
	//
	//	while (renderRenderable) {
	//		renderRenderable2 = renderRenderable;
	//		render = renderRenderable.render;
	//		pass = render.passes[0] //assuming only one pass per material
	//
	//		this.activatePass(renderRenderable, pass, camera);
	//
	//		do {
	//			// if completely in front, it will fall in a different cascade
	//			// do not use near and far planes
	//			if (!cullPlanes || renderRenderable2.node.worldBounds.isInFrustum(cullPlanes, 4)) {
	//				renderRenderable2._iRender(pass, camera, this._pRttViewProjectionMatrix);
	//			} else {
	//				renderRenderable2.cascaded = true;
	//			}
	//
	//			renderRenderable2 = renderRenderable2.next;
	//
	//		} while (renderRenderable2 && renderRenderable2.render == render && !renderRenderable2.cascaded);
	//
	//		this.deactivatePass(renderRenderable, pass);
	//
	//		renderRenderable = renderRenderable2;
	//	}
	//}

	/**
	 * Draw a list of renderables.
	 *
	 * @param renderables The renderables to draw.
	 */
	public drawRenderables(renderRenderables: _Render_RenderableBase[]): void {
		let index: number = 0;
		const len: number = renderRenderables.length;
		let renderRenderable: _Render_RenderableBase = renderRenderables[index];

		let renderMaterial: _Render_MaterialBase;
		let numPasses: number;

		let i: number;
		let r: _Render_RenderableBase;

		while (index < len) {
			renderMaterial = renderRenderable.renderMaterial;
			numPasses = renderMaterial ? renderMaterial.numPasses : 1;

			if (this._activeMasksDirty || this._checkMaskOwners(renderRenderable.entity.maskOwners)) {
				if (!(this._activeMaskOwners = renderRenderable.entity.maskOwners)) {
					//re-establish stencil settings (if not inside another mask)
					if (!this._maskConfig)
						this._context.disableStencil();
				} else {
					this._renderMasks(this._activeMaskOwners);
				}
				this._activeMasksDirty = false;
			}

			//iterate through each shader object
			for (let p: number = 0; p < numPasses; p++) {
				renderMaterial && renderMaterial.activatePass(p);

				i = index;
				r = renderRenderable;
				// Compare the entity's mask owners, the same list applied above.
				// A cache quad takes its parent's owners, so the node's own list
				// can differ and would break the batch without a change.
				do {
					///console.log("maskOwners", renderRenderable2.maskOwners);
					r.draw();

					if (++i == len)
						break;

					r = renderRenderables[i];

				} while (r.renderMaterial == renderMaterial
						&& !(this._activeMasksDirty = this._checkMaskOwners(r.entity.maskOwners)));

				renderMaterial && renderMaterial.deactivatePass();
			}

			index = i;
			renderRenderable = r;
		}
	}

	/**
	 * Assign the context once retrieved
	 */
	private onContextUpdate(event: StageEvent): void {
		this._context = <IContextGL> this.stage.context;
	}

	/*
	 public get iBackground():Texture2DBase
	 {
	 return this._background;
	 }
	 */

	/*
	 public set iBackground(value:Texture2DBase)
	 {
	 if (this._backgroundImageRenderer && !value) {
	 this._backgroundImageRenderer.dispose();
	 this._backgroundImageRenderer = null;
	 }

	 if (!this._backgroundImageRenderer && value)
	 {

	 this._backgroundImageRenderer = new BackgroundImageRenderer(this._stage);

	 }

	 this._background = value;

	 if (this._backgroundImageRenderer)
	 this._backgroundImageRenderer.texture = value;
	 }
	 */
	/*
	 public get backgroundImageRenderer():BackgroundImageRenderer
	 {
	 return _backgroundImageRenderer;
	 }
	 */

	/**
	 *
	 */
	public onSizeInvalidate(event: ViewEvent | StageEvent): void {
		if (this._pRttBufferManager) {
			this._pRttBufferManager.viewWidth = this.view.width;
			this._pRttBufferManager.viewHeight = this.view.height;
		}

		this._depthTextureDirty = true;

		this.onInvalidate();
	}

	/**
	 *
	 * @param node
	 * @returns {boolean}
	 */
	public enterNode(node: INode): boolean {
		const maskOrFrustrum = (
			this._maskConfig
			|| node.isInFrustum(
				<ContainerNode> this._asset,
				this._cullPlanes,
				this._numCullPlanes,
				PickGroup.getPool(this.view)));

		const enter = node._collectionMark != RendererBase._collectionMark
			&& node.isRenderable()
			&& this._blendInLayer(node)
			&& maskOrFrustrum
			&& node.getMaskId() == this._maskId;

		node._collectionMark = RendererBase._collectionMark;

		return enter;
	}

	// ALPHA and ERASE are drawn only inside a layer, as in Flash
	private _blendInLayer(node: INode): boolean {
		const blendMode = node.container.blendMode;

		return (blendMode !== BlendMode.ALPHA && blendMode !== BlendMode.ERASE)
			|| this.assetType == CacheRenderer.assetType;
	}


	// Map world frustum planes into the global node's space, where bounds exclude the root matrix.
	private _planesInGlobalSpace(globalNode: ContainerNode): Array<Plane3D> {
		const planes = this._cullPlanes;
		if (!planes || !this._numCullPlanes)
			return planes;
		const raw = globalNode.getMatrix3D()._rawData;
		if (raw[0] === 1 && raw[1] === 0 && raw[4] === 0 && raw[5] === 1 && raw[12] === 0 && raw[13] === 0 && raw[10] === 1 && raw[14] === 0)
			return planes;
		const out = this._globalPlanes || (this._globalPlanes = [new Plane3D(), new Plane3D(), new Plane3D(), new Plane3D(), new Plane3D(), new Plane3D()]);
		for (let i = 0; i < this._numCullPlanes; i++) {
			const p = planes[i];
			const o = out[i];
			o.a = raw[0] * p.a + raw[1] * p.b + raw[2] * p.c;
			o.b = raw[4] * p.a + raw[5] * p.b + raw[6] * p.c;
			o.c = raw[8] * p.a + raw[9] * p.b + raw[10] * p.c;
			o.d = p.d - (p.a * raw[12] + p.b * raw[13] + p.c * raw[14]);
		}
		return out;
	}

	public getTraverser(node: ContainerNode): IPartitionTraverser | void {

		// mask nodes are only drawn by their mask renderer, or as the bitmap mask of their owner
		// when the owner visits it after all its other content (see ContainerNode.acceptTraverser)
		const isBitmapMask: boolean = this.isBitmapMaskVisit;
		if (!isBitmapMask && node.getMaskId() != this._maskId)
			return;

		// a zero or non-finite concatenated determinant collapses the node
		const nodeRaw = node.getMatrix3D()._rawData;
		const nodeDet = nodeRaw[0] * nodeRaw[5] - nodeRaw[1] * nodeRaw[4];
		if (!nodeDet || !isFinite(nodeDet))
			return;

		if (node.renderToImage && this._blendInLayer(node)) {
			//new node for the container
			const localNode: ContainerNode = node.getLocalNode();
			const boundsPicker: BoundsPicker = PickGroup.getPool(this.rootView).getBoundsPicker(node);

			// a bitmap mask covers its owner's whole image (see _updateBounds), so it is drawn
			// even when its own bounds are empty or off screen: an empty mask hides the owner
			if (!isBitmapMask
				&& !boundsPicker._isInFrustumInternal(node.partitionNode.globalNode, this._cullPlanes, this._numCullPlanes))
				return;

			const traverser: CacheRenderer = this._traverserGroup.getRenderer<CacheRenderer>(node.getLocalView(this.stage), localNode);

			traverser.renderableSorter = null;
			// the bounds and blend of a renderer depend on whether it draws a bitmap mask
			traverser.isBitmapMask = isBitmapMask;
			traverser.setParent(this);
			traverser.rootView = this.rootView;

			// recache when the draw matrix scale changed
			if (!traverser._boundsDirty
				&& traverser._drawScale !== traverser._getDrawScale())
				traverser.onInvalidate();

			// Position-only invalidation marks pads dirty. Refresh here (not
			// in IHP) and recache if the clipped pad size changed, or if the
			// pad is clipped on an axis and the visible window on that axis
			// changed. An unclipped cache still skips a position-only move.
			if (!isBitmapMask && traverser._boundsDirty) {
				const pad = traverser._paddedBounds;
				const ow = pad.width, oh = pad.height;
				const content = traverser._contentBounds;
				const cx = content.x, cy = content.y;
				traverser.getPaddedBounds();
				if (pad.width !== ow || pad.height !== oh
					|| content.x !== cx || content.y !== cy)
					traverser.onInvalidate();
			}

			//if (this._invalid) {
			this._renderEntity = this.abstractions.getAbstraction<RenderEntity>(node);

			// project onto camera's z-axis
			this._renderEntity.zIndex = this._cameraTransform.position
				.subtract(node.getPosition())
				.dotProduct(this._cameraForward) + node.container.zOffset;

			//save sceneTransform
			this._renderEntity.renderSceneTransform = node.getRenderMatrix3D(this._cameraTransform);

			// a CacheRenderer has its colour transform inside the image, unless it has filters,
			// which Flash applies before the colour transform
			const filters = node.container.filters;
			this._renderEntity.colorTransform = (filters && filters.length > 0)
				? node.getColorTransform()
				: ContainerNode.nullColorTransform;

			// Outside masks stay on the quad. The local root does not inherit
			// a parent's owners; reuse the parent's list when this node is
			// not itself a mask.
			this._renderEntity.maskOwners = (node.getMaskId() == -1 && node.parent.getMaskOwners()) || undefined;

			// keep a bitmap mask image in step with the bounds of its owner
			if (isBitmapMask && !traverser.getPaddedBounds().equals(this.getPaddedBounds()))
				traverser.onInvalidate();

			//apply CacheRenderer as renderable (a bitmap mask is visited after all other content)
			this.applyTraversable(traverser);

			return traverser;
		}

		return this;
	}

	public applyEntity(node: ContainerNode): void {
		const entity = node.container.getEntity();

		if (entity) {
			this._pickEntity = PickGroup.getPool(this.rootView).abstractions.getAbstraction<PickEntity>(node);

			if (!this._pickEntity._isInFrustumInternal(node.partitionNode.globalNode, this._cullPlanes, this._numCullPlanes))
				return;

			this._renderEntity = this.abstractions.getAbstraction<RenderEntity>(node);

			// project onto camera's z-axis
			this._renderEntity.zIndex = this._cameraTransform.position
				.subtract(node.getPosition())
				.dotProduct(this._cameraForward) + node.container.zOffset;

			//save sceneTransform
			this._renderEntity.renderSceneTransform = node.getRenderMatrix3D(this._cameraTransform);

			//save colorTransform
			this._renderEntity.colorTransform = node.getColorTransform();

			//save mask owners
			this._renderEntity.maskOwners = node.getMaskOwners();

			//collect renderables
			entity._acceptTraverser(this);
		} else {
			//check if we have a RenderEntity abstraction and if so, clear it!
			this.abstractions.checkAbstraction(node)?.onClear();
			PickGroup.getPool(this.rootView).abstractions.checkAbstraction(node)?.onClear();
		}
	}

	public applyTraversable(renderable: IRenderable): void {
		const renderRenderable: _Render_RenderableBase = this._renderEntity.abstractions.getAbstraction<_Render_RenderableBase>(renderable);

		//store renderable properties
		renderRenderable.cascaded = false;

		const renderMaterial: _Render_MaterialBase = renderRenderable.renderMaterial;
		renderRenderable.materialID = renderMaterial.materialID;
		renderRenderable.renderOrderId = renderMaterial.renderOrderId;

		if (renderMaterial.requiresBlending) {
			this._blendedRenderables.push(renderRenderable);
		} else {
			this._opaqueRenderables.push(renderRenderable);
		}

		//need to re-trigger stageElements getter in case animator has changed
		this._pNumElements += renderRenderable.stageElements.elements.numElements;
	}

	protected _renderMasks(maskOwners: ContainerNode[]): void {
		//calculate the bit index of maskConfig devided by two
		const halfBitIndex: number = Math.log2(this._maskConfig) >> 1;

		//create a new base and config value for the mask to be rendered
		//maskBase set to next odd significant bit
		const newMaskBase: number = this._maskConfig ? Math.pow(2, (halfBitIndex + 1) << 1) : 1;
		let newMaskConfig: number = newMaskBase;

		if (newMaskConfig > 0xff) {
			console.warn('[RenderBase] Mask bit overflow, maskConfig %d', newMaskConfig);
			return;
		}

		this._context.enableStencil();

		const numLayers: number = maskOwners.length;
		let children: INode[];
		//let children: IContainer[];
		let numChildren: number;
		let first: boolean = true;

		for (let i: number = 0; i < numLayers; ++i) {
			children = maskOwners[i].getMasks();
			numChildren = children.length;

			// A scrollRect node is listed last and clips the owner's other
			// masks, so it is written as its own layer to intersect them.
			let start: number = 0;
			let end: number = (maskOwners[i].container.scrollRect && numChildren > 1)
				? numChildren - 1
				: numChildren;

			while (start < numChildren) {
				this._context.setStencilActions(
					ContextGLTriangleFace.FRONT_AND_BACK,
					(first) ? ContextGLCompareMode.ALWAYS
						: ContextGLCompareMode.EQUAL,
					ContextGLStencilAction.SET,
					ContextGLStencilAction.SET,
					ContextGLStencilAction.KEEP);

				first = false;

				//flips between read odd write even to read even write odd
				this._context.setStencilReferenceValue(
					0xFF,
					newMaskConfig,
					newMaskConfig = (newMaskConfig & newMaskBase) + newMaskBase);

				//clears write mask to zero
				this._context.clear(0, 0, 0, 0, 0, 0, ContextGLClearMask.STENCIL);
				// for (let j: number = 0; j < numChildren; ++j)
				// 	this._maskGroup.getRenderer(this.view.getNode(children[j])).render(true, 0, 0, newMaskConfig);
				for (let j: number = start; j < end; ++j)
					this._maskGroup.getRenderer(this.view, children[j]).render(true, 0, 0, newMaskConfig);

				start = end;
				end = numChildren;
			}
		}

		if (!first) {
			this._context.setStencilActions(
				ContextGLTriangleFace.FRONT_AND_BACK,
				ContextGLCompareMode.EQUAL,
				ContextGLStencilAction.SET,
				ContextGLStencilAction.SET,
				ContextGLStencilAction.KEEP);
		}

		//reads from mask output, writes to previous mask state
		this._context.setStencilReferenceValue(0xFF, newMaskConfig, this._maskConfig);

		//re-establish color mask settings (if not inside another mask)
		if (!this._disableColor) {
			this._context.setColorMask(true, true, true, true);
		}
	}

	private _checkMaskOwners(maskOwners: ContainerNode[]): boolean {
		if (this._activeMaskOwners == null || maskOwners == null)
			return Boolean(this._activeMaskOwners != maskOwners);

		if (this._activeMaskOwners.length != maskOwners.length)
			return true;

		const numLayers: number = maskOwners.length;
		let numMasks: number;
		let masks: INode[];
		let activeNumMasks: number;
		let activeMasks: INode[];

		for (let i: number = 0; i < numLayers; i++) {
			masks = maskOwners[i].getMasks();
			numMasks = masks.length;
			activeMasks = this._activeMaskOwners[i].getMasks();
			activeNumMasks = activeMasks.length;
			if (activeNumMasks != numMasks)
				return true;

			for (let j: number = 0; j < numMasks; j++) {
				if (activeMasks[j] != masks[j])
					return true;
			}
		}

		return false;
	}

	public _onInvalidateStyle(): void {
		for (const key in this._renderObjects)
			this._renderObjects[key]._onInvalidateStyle();
	}

	// scale of the draw root, carried by the hierarchy global node
	private _getDrawScale(): number {
		const raw = (<ContainerNode> this._asset).partitionNode.globalNode.getMatrix3D()._rawData;
		// geometric mean of both axes; exact for uniform scales
		const scale = Math.sqrt(Math.abs(raw[0] * raw[5] - raw[1] * raw[4]));

		return isFinite(scale) && scale > 0 && Math.abs(scale - 1) > 0.0001 ? scale : 1;
	}

	protected _updateBounds(): void {
		this._boundsDirty = false;

		const node: ContainerNode = <ContainerNode> this._asset;
		const matrix3D = this._renderMatrix;
		const container = node.container;
		const rootView = this.rootView;
		const pad = this._paddedBounds;

		let viewScale = Math.min(3, rootView.height * this.stage.pixelRatio * rootView.projection.scale / 1000);
		const drawScale = this._drawScale = this._getDrawScale();
		// bounds already include the root matrix, so cache scale is the view scale
		let scale = viewScale;

		// limit cache size and keep the content within the camera far plane
		if (drawScale > 1 && viewScale * drawScale > 3) {
			scale = 3 / drawScale;
			viewScale = scale;
		}

		this._boundsScale = scale;
		this._filterScale = viewScale;

		matrix3D.identity();

		if (scale !== 1)
			matrix3D.appendScale(scale, scale, scale);

		if (this.isBitmapMask) {
			// a bitmap mask covers the whole image of its owner, so that owner pixels
			// outside the mask's own bounds are multiplied by zero alpha.
			// Its own bounds are not needed, so skip computing them.
			matrix3D.invert();
			pad.copyFrom(this.parent.getPaddedBounds());
			return;
		}

		this._bounds.copyFrom(this._boundsPicker.getBoxBounds(node.partitionNode.globalNode, true, true));
		// bounds exclude the root matrix, cache content includes it
		node.partitionNode.globalNode.getMatrix3D().transformBox(this._bounds, this._bounds);

		matrix3D.transformBox(this._bounds, this._bounds);
		matrix3D.invert();

		if (this.useNonNativeBlend) {
			//set to bounds of parent
			const parentBounds = this.parent.getPaddedBounds();

			pad.setTo(
				parentBounds.x,
				parentBounds.y,
				parentBounds.width,
				parentBounds.height
			);

			this._style.image = <Image2D> this.parent.style.image;
			this._style.sampler = new ImageSampler(false, false, false);
		} else {
			pad.setTo(
				this._bounds.x,
				this._bounds.y,
				this._bounds.width,
				this._bounds.height
			);

			if (container.filters && container.filters.length > 0) {
				container.filters.forEach((e) => e && (e.imageScale = viewScale));
				this.stage.filterManager.computeFiltersPadding(pad, container.filters, pad);
			}

			if (this.blendMode == BlendMode.ALPHA) {
				// no transparent padding for ALPHA, as it would clear the pixels underneath it
				pad.width = Math.ceil(pad.right) - (pad.x = Math.floor(pad.x));
				pad.height = Math.ceil(pad.bottom) - (pad.y = Math.floor(pad.y));
			} else {
				pad.x = (pad.x - 2) | 0;
				pad.y = (pad.y - 2) | 0;
				pad.width = (pad.width + 4) | 0;
				pad.height = (pad.height + 4) | 0;
			}

			// Expand by descendant cache pads (already in scaled root space).
			// Bitmap masks copy this renderer's pads, so they must not be unioned.
			// When the owner no longer has a bitmap mask (cacheAsBitmap flipped
			// off), detach the leftover child so it is not kept as a sibling
			// of the stencil path and isBitmapParent does not stay set.
			for (let i = this._numChildren - 1; i >= 0; i--) {
				const child = this._children[i];
				if (child.isBitmapMask) {
					if (!node.bitmapMaskNode)
						child.onClear();
					continue;
				}

				const cpad = child._paddedBounds;
				const wasDirty = child._boundsDirty;
				const cow = cpad.width, coh = cpad.height;
				const ccontent = child._contentBounds;
				const ccx = ccontent.x, ccy = ccontent.y;
				// A nested cache may not be visited this frame (it is composed
				// from inside this cache). A zero-plane frustum test fails only
				// when the child has no box; onClear detaches it.
				if (!child._boundsPicker._isInFrustumInternal(node.partitionNode.globalNode, this._cullPlanes, 0)) {
					child.onClear();
					continue;
				}
				pad.union(child.getPaddedBounds(), pad);
				// Recache it if a pad refresh changed its clipped size or a
				// clipped-axis window.
				if (wasDirty && (cpad.width !== cow || cpad.height !== coh
					|| ccontent.x !== ccx || ccontent.y !== ccy))
					child.onInvalidate();
			}

			const rootBounds: Rectangle = new Rectangle(0, 0, rootView.width * this.stage.pixelRatio, rootView.height * this.stage.pixelRatio);

			if (rootView.target) {
				const box: Box = RendererBase._tmpBox;
				box.x = rootBounds.x;
				box.y = rootBounds.y;
				box.z = 0;
				box.width = rootBounds.width;
				box.height = rootBounds.height;
				box.depth = 0;

				const matrix3D: Matrix3D = RendererBase._tmpMatrix3D;
				matrix3D.copyFrom(rootView.projection.transform.matrix3D);

				matrix3D.appendScale(scale, scale, scale);

				matrix3D.transformBox(box, box);

				rootBounds.setTo(box.x, box.y, box.width, box.height);
			}

			// Clip an axis only when the full padded bounds (filters
			// included) exceed the view on that axis. Smaller caches keep
			// their full pad even when partly off-screen, so a translation
			// does not resize the texture.
			const clipX = pad.width > rootBounds.width;
			const clipY = pad.height > rootBounds.height;
			const unclippedX = pad.x;
			const unclippedY = pad.y;

			if (clipX) {
				if (pad.left < rootBounds.left)
					pad.left = rootBounds.left;

				if (pad.right > rootBounds.right)
					pad.right = rootBounds.right;
			}

			if (clipY) {
				if (pad.top < rootBounds.top)
					pad.top = rootBounds.top;

				if (pad.bottom > rootBounds.bottom)
					pad.bottom = rootBounds.bottom;
			}

			// Recache on a move only when the full padded bounds (filters
			// included) are clipped on that axis, using the same clip test
			// as above. Store 0 on an unclipped axis.
			this._contentBounds.setTo(
				clipX ? pad.x - unclippedX : 0,
				clipY ? pad.y - unclippedY : 0,
				pad.width,
				pad.height);

			if (pad.width <= 0 || pad.height <= 0) {
				console.warn('width and height have to be positive integers');
			}
		}
	}

	public _initRender(target: Image2D) {
		const pad = this._paddedBounds;
		const scale = this._boundsScale;
		const matrix3D = this._renderMatrix;
		const view = this.view;
		const proj = view.projection;

		matrix3D.setPosition(matrix3D._rawData[12], matrix3D._rawData[13], -1000);

		// without this we will handle empty image when target is big (scale > +3)
		proj.far = 4000;
		proj.near = 1;
		proj.transform.matrix3D = matrix3D;
		proj.ratio = (target.width / target.height);
		proj.originX = -1 - 2 * pad.x / target.width;
		proj.originY = -1 - 2 * pad.y / target.height;
		proj.scale = scale * 1000 / target.height;

		view.target = target;
	}
}