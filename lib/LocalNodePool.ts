import { AbstractionSet, IAbstraction, IAsset, UUID } from '@awayjs/core';
import { ContainerNode, IContainer, INodePool } from '@awayjs/view';

/**
 * CacheRenderer-owned pool for a cache's local ContainerNode tree.
 *
 * The pool root is stashed before init so child init (which may need
 * `.root` while attaching existing children) does not create a second
 * root. AbstractionSet only records a node after getNewAbstraction
 * returns, so the set is overridden to serve and clear that root.
 */
export class LocalNodePool implements INodePool {
	public readonly id: number = UUID.Next();
	public readonly abstractions: AbstractionSet;
	public readonly rootContainer: IContainer;
	public rootNode: ContainerNode;
	public globalRoot: ContainerNode;

	private static _store: IAbstraction[] = [];

	constructor(rootContainer: IContainer) {
		this.rootContainer = rootContainer;
		this.abstractions = new LocalAbstractionSet(this);
	}

	public requestAbstraction(_asset: IAsset): IAbstraction {
		return LocalNodePool._store.length ? LocalNodePool._store.pop() : new ContainerNode();
	}

	public storeAbstraction(abstraction: IAbstraction, _assetType?: string): void {
		if (abstraction === this.rootNode)
			this.rootNode = null;
		LocalNodePool._store.push(abstraction);
	}

	/**
	 * The pool is the sole owner of local-node teardown. A node's onClear
	 * does not walk children, and a display object's clear() only reaches
	 * the nodes registered on that object. Snapshot first because onClear
	 * mutates the set. Unregister before onClear so a dying mask cannot
	 * IHP a same-pool owner that is already cleared (or about to be).
	 */
	public clear(): void {
		const nodes: ContainerNode[] = [];
		if (this.rootNode)
			nodes.push(this.rootNode);
		this.abstractions.forEach((entry: IAsset) => {
			const node = <ContainerNode> <unknown> entry;
			if (node !== this.rootNode)
				nodes.push(node);
		});
		for (let i = 0; i < nodes.length; i++) {
			const container = nodes[i].container;
			if (container)
				delete container._containerNodes[this.id];
		}
		for (let i = 0; i < nodes.length; i++)
			nodes[i].onClear();
	}

	public getNode(container: IContainer): ContainerNode {
		if (container === this.rootContainer) {
			if (this.rootNode)
				return this.rootNode;

			const node = <ContainerNode> this.requestAbstraction(container);
			this.rootNode = node;
			node.init(container, this);
			return node;
		}

		return this.abstractions.getAbstraction<ContainerNode>(container);
	}
}

class LocalAbstractionSet extends AbstractionSet {
	constructor(private readonly _localPool: LocalNodePool) {
		super(_localPool);
	}

	public getAbstraction<T extends IAbstraction>(asset: IAsset): T {
		if (asset === this._localPool.rootContainer && this._localPool.rootNode)
			return <T> <unknown> this._localPool.rootNode;

		return super.getAbstraction(asset);
	}

	public clearAbstraction(id: number, assetType: string): void {
		const pool = this._localPool;
		if (pool.rootNode && pool.rootContainer.id === id) {
			pool.storeAbstraction(pool.rootNode);
			return;
		}

		super.clearAbstraction(id, assetType);
	}
}
